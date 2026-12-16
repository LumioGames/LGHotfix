import { createHash } from 'node:crypto'
import { lstat, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { verifySignedPayload } from '../protocol.js'
import { BYTECODE_TARGETS, bundledAssets, bundledObjectPath, MAX_PROBE_BYTES } from '../hotfix/protocol.js'
import { parseJson, verifyObject } from './files.js'

export function checkTargets(targets) {
  if (!Array.isArray(targets) || !targets.length || targets.length > BYTECODE_TARGETS.length ||
      new Set(targets).size !== targets.length || !targets.every(target => BYTECODE_TARGETS.includes(target))) {
    throw new Error('targets 需要 1 至 6 个不同的受支持目标')
  }
}

// 同一逻辑条目只有 data 的字节可以因目标而异。共享对象在每个源站只有一个 MIME。
function sharedManifest({ manifest, probe }) {
  const { target, assets, ...common } = manifest
  return { ...common, minProgramVersion: probe.minProgramVersion,
    assets: assets.map(({ size, sha256, ...entry }) => entry.kind === 'data' ? entry : { ...entry, size, sha256 }) }
}

function matrixIndex(releases) {
  const shared = sharedManifest(releases[0])
  const { format, app, channel, abi, sequence, release, minProgramVersion } = shared
  const objects = new Map()
  const targets = []
  for (const item of releases) {
    if (item !== releases[0] && !isDeepStrictEqual(sharedManifest(item), shared)) {
      throw new Error('目标间的发行范围、资源定义或业务代码不一致')
    }
    for (const asset of item.manifest.assets) {
      const prior = objects.get(asset.sha256)
      if (prior && (prior.kind !== asset.kind || prior.size !== asset.size || prior.type !== asset.type || prior.ext !== asset.ext)) {
        throw new Error('跨目标对象属性冲突 ' + asset.id)
      }
      objects.set(asset.sha256, asset)
    }
    targets.push({ target: item.manifest.target, probeSha256: createHash('sha256').update(item.text).digest('hex') })
  }
  return { format, app, channel, abi, sequence, release, minProgramVersion, targets }
}

export async function saveMatrix(stage, releases, sign) {
  const text = sign(matrixIndex(releases))
  if (Buffer.byteLength(text) > MAX_PROBE_BYTES) throw new Error('目标索引过大')
  await writeFile(join(stage, 'targets.json'), text)
}

async function actualDirectory(path) {
  if (!(await lstat(path)).isDirectory()) throw new Error('发行路径不是实际目录 ' + path)
}

async function verifyBundle(bundle, release, probeSha256) {
  await actualDirectory(bundle)
  await verifyObject(join(bundle, 'version.json'), { sha256: probeSha256, size: Buffer.byteLength(release.text) })
  const { manifestSize, manifestSha256 } = release.probe
  await verifyObject(join(bundle, 'bundled-catalog.json'), { sha256: manifestSha256, size: manifestSize })
  await actualDirectory(join(bundle, 'objects'))
  const seen = new Set()
  for (const asset of bundledAssets(release.manifest)) {
    if (seen.has(asset.sha256)) continue
    seen.add(asset.sha256)
    const path = join(bundle, bundledObjectPath(asset))
    await actualDirectory(dirname(path))
    await verifyObject(path, asset)
  }
}

export async function readMatrix(directory, text, crypto, openCdn) {
  const index = await verifySignedPayload(text, crypto)
  const { keyId } = parseJson(text, '目标索引')
  const targets = Array.isArray(index?.targets) && index.targets.map(entry => entry?.target)
  checkTargets(targets)
  if (!isDeepStrictEqual(new Set(await readdir(directory)), new Set(['targets.json', ...targets]))) {
    throw new Error('批量制品目录与已签名的 targets 不一致')
  }
  const releases = []
  for (const { target, probeSha256 } of index.targets) {
    const dir = join(directory, target)
    const cdn = join(dir, 'cdn-release')
    await actualDirectory(dir)
    await actualDirectory(cdn)
    const release = await openCdn(cdn)
    if (!release.probe || release.manifest.target !== target || release.envelope.keyId !== keyId) {
      throw new Error('批量制品目标或签名密钥不一致 ' + target)
    }
    await verifyBundle(join(dir, 'client-bundle'), release, probeSha256)
    releases.push(release)
  }
  if (!isDeepStrictEqual(matrixIndex(releases), index)) throw new Error('批量探针与已签名的目标索引不一致')
  return releases
}
