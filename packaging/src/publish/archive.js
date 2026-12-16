import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, webcrypto } from 'node:crypto'
import { lstat, mkdir, open, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { createWebCrypto, currentPath, objectPath, validateManifest, verifyEnvelope } from '../protocol.js'
import { isProgramFile, safeName } from '../format.js'
import { packHotfix, readHotfixManifest, saveHotfixes } from './hotfix.js'
import { readMatrix } from './matrix.js'
import { BYTECODE_TARGETS, MAX_PROBE_BYTES, versionPath } from '../hotfix/protocol.js'
import { createBusinessVM } from '../hotfix/vm.js'
import { buildDirectory, copyChecked, fileStatus, importSourceAsset, parseJson, verifyObject, writeNewFile } from './files.js'

function publicHex(privateKey) {
  const jwk = createPublicKey(privateKey).export({ format: 'jwk' })
  return Buffer.from(jwk.x, 'base64url').toString('hex')
}

function checkKeyId(id) {
  if (!safeName(id)) {
    throw new Error('keyId 应为安全的 ASCII 标识')
  }
}

async function signingKey() {
  const path = process.env.UPDATE_KIT_SIGNING_KEY_FILE
  if (!path) throw new Error('请设置 UPDATE_KIT_SIGNING_KEY_FILE 指向私钥文件')
  const handle = await open(path, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile() || (process.platform !== 'win32' && (info.mode & 0o077) !== 0)) {
      throw new Error('私钥需要是仅当前用户可读的普通文件')
    }
    const bytes = await handle.readFile()
    const key = createPrivateKey(bytes)
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('私钥必须是 Ed25519')
    return { key, info, digest: createHash('sha256').update(bytes).digest('hex') }
  } finally { await handle.close() }
}

export async function generateKeys(privatePath, publicPath, id) {
  checkKeyId(id)
  if (resolve(privatePath) === resolve(publicPath)) throw new Error('私钥和公钥需要单独的路径')
  await mkdir(dirname(resolve(privatePath)), { recursive: true })
  await mkdir(dirname(resolve(publicPath)), { recursive: true })
  const { privateKey } = generateKeyPairSync('ed25519')
  const publicJson = JSON.stringify({ [id]: publicHex(privateKey) }, null, 2) + '\n'
  const pem = privateKey.export({ format: 'pem', type: 'pkcs8' })
  await writeNewFile(privatePath, pem, 0o600)
  try { await writeNewFile(publicPath, publicJson) } catch (error) {
    await rm(privatePath)
    throw error
  }
}

function envelopeText(keyId, key, manifest) {
  checkKeyId(keyId)
  const payload = JSON.stringify(manifest)
  const signature = sign(null, Buffer.from(payload, 'utf8'), key).toString('hex')
  return JSON.stringify({ keyId, payload, signature }) + '\n'
}

async function saveCatalog(stage, manifest, keyId, key) {
  await writeFile(join(stage, 'manifest.json'), envelopeText(keyId, key, manifest))
  await writeFile(join(stage, 'catalog.json'), JSON.stringify(manifest, null, 2) + '\n')
  return manifest
}

export async function packRelease(configPath, output) {
  const config = parseJson(await readFile(configPath, 'utf8'), '发布配置')
  const { app, target, channel, abi, sequence, release, keyId } = config
  const identity = { format: 1, app, target, channel, abi, sequence, release }
  checkKeyId(keyId)
  if (config.format !== undefined && ![1, 2].includes(config.format)) throw new Error('不支持的 format 版本')
  if (config.targets !== undefined && (config.format !== 2 || target !== undefined)) {
    throw new Error('targets 仅允许 format 2，不能与 target 同时指定')
  }
  const signer = await signingKey()
  if (config.format === 2) {
    return buildDirectory(output, stage => packHotfix(configPath, config, stage, signer, probe => envelopeText(keyId, signer.key, probe)))
  }
  if (!Array.isArray(config.assets)) throw new Error('发布配置需要 assets 数组')
  return buildDirectory(output, async stage => {
    await mkdir(join(stage, 'objects'))
    const assets = []
    for (const { id, type, file, kind, fileByTarget } of config.assets) {
      if (fileByTarget !== undefined) throw new Error('fileByTarget 需要 format 2 的 targets')
      if (kind === 'bytecode') throw new Error('Bytecode 需要 format 2 的授权')
      if (typeof file !== 'string' || !file) throw new Error('素材需要有效的 file 路径')
      if (isProgramFile(file)) {
        throw new Error('可执行资源随程序包发布 ' + file)
      }
      const source = resolve(dirname(configPath), file)
      const content = await importSourceAsset(source, stage, signer)
      assets.push({ id, type, ...content })
    }
    assets.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
    const manifest = validateManifest({ ...identity, assets })
    return saveCatalog(stage, manifest, keyId, signer.key)
  })
}

async function releaseEnvelope(directory, nested = false) {
  const index = !nested && await fileStatus(join(directory, 'targets.json'))
  if (!nested && !index && (await readdir(directory)).some(name => BYTECODE_TARGETS.includes(name))) {
    throw new Error('批量制品缺少已签名的 targets.json')
  }
  const path = join(directory, index ? 'targets.json' : 'version.json')
  const info = index || await fileStatus(path)
  if (!info && !nested) return { text: await readFile(join(directory, 'manifest.json'), 'utf8') }
  if (!info) throw new Error('批量制品缺少 version.json ' + directory)
  if (!info.isFile() || info.size > MAX_PROBE_BYTES) throw new Error('Invalid probe file or size')
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(path))
  return { text, hotfix: true, batch: Boolean(index) }
}

export async function openReleases(directory, keys, sourceEnvelope) {
  const source = sourceEnvelope ?? await releaseEnvelope(directory)
  const crypto = createWebCrypto(keys, webcrypto.subtle)
  const releases = source.batch
    ? await readMatrix(directory, source.text, crypto, async cdn => openRelease(cdn, crypto, await releaseEnvelope(cdn, true)))
    : [await openRelease(directory, crypto, source)]
  return { releases, batch: source.batch }
}

async function openRelease(directory, crypto, { text, hotfix }) {
  const untrusted = parseJson(text, '发布信封')
  const claimedScope = parseJson(untrusted.payload, '签名内容')
  const metadata = hotfix
    ? await readHotfixManifest(directory, text, claimedScope, crypto)
    : { manifest: await verifyEnvelope(text, claimedScope, crypto) }
  const { manifest, probe, catalog } = metadata
  if (!hotfix) {
    const base = parseJson(await readFile(join(directory, 'catalog.json'), 'utf8'), '基础资源清单')
    if (!isDeepStrictEqual(base, manifest)) throw new Error('catalog.json 与已签名清单不一致')
  }
  if (!(await lstat(join(directory, 'objects'))).isDirectory()) throw new Error('objects 不是实际目录')
  const objects = new Map()
  for (const asset of manifest.assets) {
    const prior = objects.get(asset.sha256)
    if (prior && prior.size !== asset.size) throw new Error('相同摘要声明了不同的长度')
    objects.set(asset.sha256, asset)
  }
  for (const asset of objects.values()) {
    const path = join(directory, objectPath(asset.sha256))
    if (asset.kind !== 'bytecode') {
      await verifyObject(path, asset)
      continue
    }
    // 外部签发的制品也须通过解释器校验。摘要与结构校验使用同一份受限大小的字节。
    const info = await lstat(path)
    if (!info.isFile() || info.size !== asset.size) throw new Error('Invalid bytecode file or size ' + path)
    const bytes = await readFile(path)
    if (bytes.length !== asset.size || await crypto.digest(bytes) !== asset.sha256) {
      throw new Error('Bytecode SHA-256 mismatch ' + path)
    }
    createBusinessVM(bytes)
  }
  const files = [...objects.values()].map(asset => ({ ...asset, path: objectPath(asset.sha256) }))
  if (catalog) files.push(catalog)
  const head = hotfix ? versionPath(manifest) : currentPath(manifest)
  return { directory, text, manifest, probe, envelope: untrusted, objects: [...objects.values()], files, head, crypto }
}

export async function rollBack(directory, sequence, output) {
  const { key, digest } = await signingKey()
  const source = await releaseEnvelope(directory)
  const { keyId } = parseJson(source.text, '回滚源信封')
  checkKeyId(keyId)
  const { releases, batch } = await openReleases(directory, { [keyId]: publicHex(key) }, source)
  if (!Number.isSafeInteger(sequence) || sequence <= releases[0].manifest.sequence) {
    throw new Error('回滚序号必须高于原清单的序号')
  }
  const manifests = releases.map(release => ({ ...release.manifest, sequence }))
  return buildDirectory(output, async stage => {
    await mkdir(join(stage, 'objects'))
    const copied = new Set()
    for (const archive of releases) {
      for (const asset of archive.objects) {
        if (asset.sha256 === digest) throw new Error('签名私钥不能作为素材')
        if (copied.has(asset.sha256)) continue
        const path = objectPath(asset.sha256)
        await copyChecked(join(archive.directory, path), join(stage, path), asset)
        copied.add(asset.sha256)
      }
    }
    if (source.hotfix) {
      return saveHotfixes(stage, manifests, releases[0].probe.minProgramVersion, payload => envelopeText(keyId, key, payload), batch)
    }
    return saveCatalog(stage, manifests[0], keyId, key)
  })
}
