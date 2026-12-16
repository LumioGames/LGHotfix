import { createHash } from 'node:crypto'
import { glob, link, lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isProgramFile } from '../format.js'
import { objectPath, validDataExtension } from '../protocol.js'
import {
  BYTECODE_TARGETS, bundledAssets, bundledObjectPath, compareProgramVersions, manifestPath, MAX_BYTECODE_BYTES,
  MAX_MANIFEST_BYTES, MAX_PROBE_BYTES, validateManifestV2, verifyManifest, verifyProbe,
} from '../hotfix/protocol.js'
import { decodeUtf8 } from '../hotfix/utf8.js'
import { createBusinessVM } from '../hotfix/vm.js'
import { copyChecked, importSourceAsset } from './files.js'
import { checkTargets, saveMatrix } from './matrix.js'

async function createCdnDirectory(stage) {
  const cdn = join(stage, 'cdn-release')
  await mkdir(join(cdn, 'objects'), { recursive: true })
  await mkdir(join(cdn, 'manifests'))
  return cdn
}

async function sourceEntries(root, config) {
  const { assets = [], rules = [], targets } = config
  if (!Array.isArray(assets) || !Array.isArray(rules)) throw new Error('assets 和 rules 应为数组')
  const entries = []
  const selected = new Set()
  async function sourcePath(file, kind, rule = false) {
    if (typeof file !== 'string' || !file) throw new Error('素材需要有效的 file 路径')
    const confined = targets !== undefined || rule || kind === 'bytecode'
    if (confined && (isAbsolute(file) || file.split(/[\\/]/).includes('..'))) throw new Error('无效的相对 file 路径 ' + file)
    const source = await realpath(resolve(root, file))
    const fromRoot = relative(root, source)
    if (confined && (isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith('..' + sep))) {
      throw new Error('素材越出配置目录 ' + file)
    }
    if (kind === 'bytecode') {
      if (!['.ts', '.lgbc'].some(ext => file.endsWith(ext) && source.endsWith(ext))) {
        throw new Error('Bytecode 只允许 .ts 或 .lgbc 文件 ' + file)
      }
    } else {
      const permitted = kind === 'script'
        ? file.endsWith('.mjs') && source.endsWith('.mjs')
        : !isProgramFile(file) && !isProgramFile(source)
      if (!permitted) throw new Error('不允许的程序文件 ' + file)
    }
    if (rule && selected.has(source)) throw new Error('素材规则或显式文件重复 ' + file)
    selected.add(source)
    return source
  }
  for (const asset of assets) {
    const { file, fileByTarget, kind = 'data', id, group, type, ext, deps } = asset ?? {}
    if (kind === 'bytecode' && (config.allowBytecode !== true || (!targets && !BYTECODE_TARGETS.includes(config.target)))) {
      throw new Error('Bytecode 需要受支持的 target 和 allowBytecode: true')
    }
    const overrides = new Map()
    if (fileByTarget !== undefined) {
      if (kind !== 'data' || !targets || !fileByTarget || typeof fileByTarget !== 'object' || Array.isArray(fileByTarget)) {
        throw new Error('fileByTarget 只允许批量 data 条目的目标到文件映射')
      }
      for (const [target, path] of Object.entries(fileByTarget)) {
        if (!targets.includes(target)) throw new Error('fileByTarget 包含未选择的目标 ' + target)
        overrides.set(target, await sourcePath(path, kind))
      }
    }
    entries.push({ source: await sourcePath(file, kind), overrides, entry: { id, group, type, ext, deps, kind } })
  }
  for (const rule of rules) {
    for (const field of Object.keys(rule)) {
      if (!['match', 'group', 'idPrefix', 'type', 'ext'].includes(field)) throw new Error('不支持的目录规则字段 ' + field)
    }
    const { match, group, idPrefix = '', type, ext } = rule
    if (typeof match !== 'string' || !match || /[\\:{}!]/.test(match) ||
        match.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('无效的相对 match 路径 ' + match)
    if (typeof idPrefix !== 'string' || !validDataExtension(type, ext)) throw new Error('规则需要有效的 idPrefix、type 与 ext ' + match)
    let matched = false
    for await (const name of glob(match, { cwd: root })) {
      const file = name.split(sep).join('/')
      const path = join(root, file)
      const info = await lstat(path)
      if (info.isDirectory()) continue
      const id = idPrefix ? idPrefix + '/' + file : file
      entries.push({ source: await sourcePath(file, 'data', true), entry: { id, group, type, ext, kind: 'data', deps: [] } })
      matched = true
    }
    if (!matched) throw new Error('规则未匹配任何文件 ' + match)
  }
  return entries
}

async function snapshot(source, stage, signer, kind) {
  const content = await importSourceAsset(source, stage, signer)
  if (kind !== 'bytecode') return content
  const compile = source.endsWith('.ts')
  if (content.size > MAX_BYTECODE_BYTES * (compile ? 4 : 1)) throw new Error('Bytecode 输入文件过大')
  const bytes = await readFile(join(stage, objectPath(content.sha256)))
  const code = compile ? (await import('./compile.js')).compileBusiness(decodeUtf8(bytes)) : bytes
  createBusinessVM(code)
  if (!compile) return content
  const sha256 = createHash('sha256').update(code).digest('hex')
  await writeFile(join(stage, objectPath(sha256)), code)
  return { sha256, size: code.length }
}

export async function packHotfix(configPath, config, stage, signer, sign) {
  const batch = config.targets !== undefined
  if (batch) checkTargets(config.targets)
  const root = await realpath(dirname(resolve(configPath)))
  const entries = await sourceEntries(root, config)
  entries.sort((a, b) => a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0)
  const snapshots = new Map()
  const manifests = []
  await mkdir(join(stage, 'objects'))
  for (const target of config.targets ?? [config.target]) {
    const assets = []
    for (const { source, overrides, entry } of entries) {
      const path = overrides?.get(target) ?? source
      if (!snapshots.has(path)) snapshots.set(path, await snapshot(path, stage, signer, entry.kind))
      assets.push({ ...entry, ...snapshots.get(path) })
    }
    manifests.push(validateManifestV2({ ...config, target, assets }, undefined,
      config.allowScripts === true, config.allowBytecode === true))
  }
  return saveHotfixes(stage, manifests, config.minProgramVersion, sign, batch)
}

// 只链接本次暂存区中的副本，不与原素材、回滚源或任何发布镜像共享写入。
export async function saveHotfixes(stage, manifests, minProgramVersion, sign, batch) {
  compareProgramVersions(minProgramVersion, '0.0.0')
  const releases = []
  for (const manifest of manifests) {
    const dir = batch ? join(stage, manifest.target) : stage
    const cdn = await createCdnDirectory(dir)
    for (const hash of new Set(manifest.assets.map(asset => asset.sha256))) {
      const path = objectPath(hash)
      await link(join(stage, path), join(cdn, path))
    }
    releases.push(await saveHotfix(dir, cdn, manifest, minProgramVersion, sign, batch))
  }
  // 临时快照中可能有原始 .ts。仅清单引用的对象进入制品。
  await rm(join(stage, 'objects'), { recursive: true })
  if (!batch) return manifests[0]
  await saveMatrix(stage, releases, sign)
  return manifests
}

async function saveHotfix(stage, cdn, manifest, minProgramVersion, sign, batch) {
  const { format, app, target, channel, abi, sequence, release } = manifest
  const bytes = Buffer.from(JSON.stringify(manifest) + '\n')
  if (bytes.length > MAX_MANIFEST_BYTES) throw new Error('Manifest exceeds size limit')
  const manifestSha256 = createHash('sha256').update(bytes).digest('hex')
  const probe = { format, app, target, channel, abi, sequence, release, minProgramVersion,
    manifestSize: bytes.length, manifestSha256 }
  const text = sign(probe)
  if (Buffer.byteLength(text) > MAX_PROBE_BYTES) throw new Error('Signed probe exceeds size limit')
  await writeFile(join(cdn, manifestPath(manifestSha256)), bytes)
  await writeFile(join(cdn, 'version.json'), text)
  const bundle = join(stage, 'client-bundle')
  await mkdir(join(bundle, 'objects'), { recursive: true })
  await writeFile(join(bundle, 'version.json'), text)
  await writeFile(join(bundle, 'bundled-catalog.json'), bytes)
  const bundled = new Map(bundledAssets(manifest).map(asset => [asset.sha256, asset]))
  for (const asset of bundled.values()) {
    const dest = join(bundle, bundledObjectPath(asset))
    await mkdir(dirname(dest), { recursive: true })
    const source = join(cdn, objectPath(asset.sha256))
    if (batch) await link(source, dest)
    else await copyChecked(source, dest, asset)
  }
  return { manifest, probe, text }
}

export async function readHotfixManifest(directory, envelopeText, claimedScope, crypto) {
  const probe = await verifyProbe(envelopeText, claimedScope, crypto)
  const path = manifestPath(probe.manifestSha256)
  if (!(await lstat(join(directory, 'manifests'))).isDirectory()) throw new Error('manifests 不是实际目录')
  const info = await lstat(join(directory, path))
  if (!info.isFile() || info.size !== probe.manifestSize) throw new Error('Manifest size mismatch ' + path)
  const manifest = await verifyManifest(await readFile(join(directory, path)), probe, crypto, true, true)
  const catalog = { path, sha256: probe.manifestSha256, size: probe.manifestSize, type: 'application/json' }
  return { manifest, probe, catalog }
}
