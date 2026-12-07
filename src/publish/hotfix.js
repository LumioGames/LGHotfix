import { createHash } from 'node:crypto'
import { glob, lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isProgramFile } from '../format.js'
import { objectPath, validDataExtension } from '../protocol.js'
import {
  bundledAssets, bundledObjectPath, compareProgramVersions, manifestPath, MAX_MANIFEST_BYTES, MAX_PROBE_BYTES,
  validateManifestV2, verifyManifest, verifyProbe,
} from '../hotfix/protocol.js'
import { copyChecked, importSourceAsset } from './files.js'

export async function createCdnDirectory(stage) {
  const cdn = join(stage, 'cdn-release')
  await mkdir(join(cdn, 'objects'), { recursive: true })
  await mkdir(join(cdn, 'manifests'))
  return cdn
}

async function sourceEntries(root, config) {
  const { assets = [], rules = [] } = config
  if (!Array.isArray(assets) || !Array.isArray(rules)) throw new Error('assets 和 rules 应为数组')
  const entries = [...assets]
  const selected = new Set()
  for (const asset of assets) {
    if (typeof asset?.file !== 'string' || !asset.file) throw new Error('素材需要有效的 file 路径')
    selected.add(await realpath(resolve(root, asset.file)))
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
      const canonical = await realpath(path)
      const fromRoot = relative(root, canonical)
      if (isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith('..' + sep)) throw new Error('规则越出配置目录 ' + file)
      if (selected.has(canonical)) throw new Error('素材规则或显式文件重复 ' + file)
      selected.add(canonical)
      entries.push({ file, id: idPrefix ? idPrefix + '/' + file : file, group, type, ext, kind: 'data', deps: [] })
      matched = true
    }
    if (!matched) throw new Error('规则未匹配任何文件 ' + match)
  }
  return entries
}

export async function packHotfix(configPath, config, stage, signer, signProbe) {
  const root = await realpath(dirname(resolve(configPath)))
  const entries = await sourceEntries(root, config)
  const cdn = await createCdnDirectory(stage)
  const assets = []
  for (const { file, id, group, type, ext, deps, kind = 'data' } of entries) {
    const source = await realpath(resolve(root, file))
    const permitted = kind === 'script'
      ? file.endsWith('.mjs') && source.endsWith('.mjs')
      : !isProgramFile(file) && !isProgramFile(source)
    if (!permitted) throw new Error('不允许的程序文件 ' + file)
    const content = await importSourceAsset(source, cdn, signer)
    assets.push({ id, group, type, ext, deps, kind, ...content })
  }
  assets.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const manifest = validateManifestV2({ ...config, assets }, undefined, config.allowScripts === true)
  return saveHotfix(stage, cdn, manifest, config.minProgramVersion, signProbe)
}

export async function saveHotfix(stage, cdn, manifest, minProgramVersion, signProbe) {
  compareProgramVersions(minProgramVersion, '0.0.0')
  const { format, app, target, channel, abi, sequence, release } = manifest
  const bytes = Buffer.from(JSON.stringify(manifest) + '\n')
  if (bytes.length > MAX_MANIFEST_BYTES) throw new Error('Manifest exceeds size limit')
  const manifestSha256 = createHash('sha256').update(bytes).digest('hex')
  const text = signProbe({ format, app, target, channel, abi, sequence, release, minProgramVersion,
    manifestSize: bytes.length, manifestSha256 })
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
    await copyChecked(join(cdn, objectPath(asset.sha256)), dest, asset)
  }
  return manifest
}

export async function readHotfixManifest(directory, envelopeText, claimedScope, crypto) {
  const probe = await verifyProbe(envelopeText, claimedScope, crypto)
  const path = manifestPath(probe.manifestSha256)
  if (!(await lstat(join(directory, 'manifests'))).isDirectory()) throw new Error('manifests 不是实际目录')
  const info = await lstat(join(directory, path))
  if (!info.isFile() || info.size !== probe.manifestSize) throw new Error('Manifest size mismatch ' + path)
  const manifest = await verifyManifest(await readFile(join(directory, path)), probe, crypto, true)
  const catalog = { path, sha256: probe.manifestSha256, size: probe.manifestSize, type: 'application/json' }
  return { manifest, probe, catalog }
}
