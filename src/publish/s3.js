import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import { assetBaseUrl } from '../asset-base.js'
import { safeName } from '../format.js'
import { scopePath } from '../protocol.js'
import { checkPublished } from './published.js'

const immutable = 'public, max-age=31536000, immutable'
const revalidate = 'no-cache, max-age=0, must-revalidate'
const options = new Set(['type', 'bucket', 'region', 'prefix', 'endpoint', 'forcePathStyle'])
const control = '.update-kit-publish/conditions-v1'
const controlBody = 'game-update conditional writes v1\n'

function validateConfig(config) {
  for (const key of Object.keys(config)) if (!options.has(key)) throw new Error('S3 配置不支持字段 ' + key)
  if (!safeName(config.bucket) || !safeName(config.region)) throw new Error('S3 bucket 或 region 无效')
  const prefix = config.prefix ?? ''
  if (typeof prefix !== 'string') throw new Error('S3 prefix 必须是字符串')
  const normalized = prefix.replace(/\/$/, '')
  if (prefix && (!normalized || !normalized.split('/').every(safeName))) throw new Error('S3 prefix 含不安全的路径段')
  if (config.forcePathStyle !== undefined && typeof config.forcePathStyle !== 'boolean') throw new Error('forcePathStyle 必须是布尔值')
  return { prefix: normalized, endpoint: config.endpoint === undefined ? undefined : assetBaseUrl(config.endpoint) }
}

function httpStatus(error) { return error?.$metadata?.httpStatusCode }
function contention(error) { return [409, 412].includes(httpStatus(error)) }

export async function openS3Origin(config) {
  const { prefix, endpoint } = validateConfig(config)
  let sdk
  try { sdk = await import('@aws-sdk/client-s3') } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') throw new Error('S3 发布端需要安装 @aws-sdk/client-s3')
    throw error
  }
  const forcePathStyle = config.forcePathStyle ?? (endpoint && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(endpoint).hostname))
  const client = new sdk.S3Client({
    region: config.region, endpoint, forcePathStyle: Boolean(forcePathStyle),
    ignoreConfiguredEndpointUrls: true, maxAttempts: 1, requestChecksumCalculation: 'WHEN_REQUIRED',
  })
  const params = path => ({ Bucket: config.bucket, Key: prefix ? prefix + '/' + path : path })
  async function get(path) {
    try { return await client.send(new sdk.GetObjectCommand(params(path))) } catch (error) {
      if (httpStatus(error) === 404 && error.name !== 'NoSuchBucket') return null
      throw error
    }
  }
  function put(path, body, length, type, cache, condition, checksum) {
    return client.send(new sdk.PutObjectCommand({
      ...params(path), Body: body, ContentLength: length, ContentType: type, CacheControl: cache,
      ChecksumSHA256: checksum, ...condition,
    }))
  }
  async function textAt(path) {
    const found = await get(path)
    if (!found) return null
    const text = await found.Body.transformToString('utf-8')
    if (typeof found.ETag !== 'string' || !found.ETag || found.ETag.startsWith('W/')) throw new Error('源站没有返回强 ETag ' + path)
    return { text, etag: found.ETag }
  }
  const putText = (path, text, type, cache, condition) =>
    put(path, text, Buffer.byteLength(text), type, cache, condition)

  async function checkConditions() {
    let probe = await textAt(control)
    if (!probe) {
      try { await putText(control, controlBody, 'text/plain', 'no-store', { IfNoneMatch: '*' }) }
      catch (error) { if (!contention(error)) throw error }
      probe = await textAt(control)
    }
    if (probe?.text !== controlBody) throw new Error('无法验证 S3 条件写控制对象')
    // 失败的条件始终重写同一段固定探测文本。即使服务商忽略条件也不会覆盖发行数据。
    for (const condition of [{ IfNoneMatch: '*' }, { IfMatch: '"' + randomUUID() + '"' }]) {
      try { await putText(control, controlBody, 'text/plain', 'no-store', condition) }
      catch (error) { if (httpStatus(error) === 412) continue; throw error }
      throw new Error('S3 端点忽略 ' + Object.keys(condition)[0] + ' 条件写，不能安全发布')
    }
  }

  async function immutableObject(release, asset) {
    const path = asset.path
    let stored = await get(path)
    if (!stored) {
      const stream = createReadStream(join(release.directory, path))
      try {
        const cache = release.probe && path.startsWith('objects/') ? immutable + ', no-transform' : immutable
        await put(path, stream, asset.size, asset.type, cache, { IfNoneMatch: '*' },
          Buffer.from(asset.sha256, 'hex').toString('base64'))
      } catch (error) {
        if (!contention(error)) throw error
      } finally { stream.destroy() }
      stored = await get(path)
    }
    if (!stored) throw new Error('云端缺少刚准备的资源 ' + path)
    const digest = createHash('sha256')
    let size = 0
    for await (const chunk of stored.Body) {
      size += chunk.length
      if (size > asset.size) throw new Error('云端资源长度超出签名清单 ' + path)
      digest.update(chunk)
    }
    if (size !== asset.size || digest.digest('hex') !== asset.sha256) throw new Error('云端资源长度或 SHA-256 不匹配 ' + path)
  }

  async function prepare(release) {
    await checkConditions()
    const path = release.head
    const archive = 'releases/' + scopePath(release.manifest) + '/' + release.manifest.sequence + '.json'
    async function current() {
      const observed = await textAt(path)
      if (observed) await checkPublished(observed.text, release, false, path)
      return observed
    }
    await current()
    return {
      async stage() {
        for (const asset of release.files) await immutableObject(release, asset)
        let saved = await textAt(archive)
        if (!saved) {
          try { await putText(archive, release.text, 'application/json', immutable, { IfNoneMatch: '*' }) }
          catch (error) { if (!contention(error)) throw error }
          saved = await textAt(archive)
        }
        if (!saved) throw new Error('云端缺少签名历史清单 ' + archive)
        await checkPublished(saved.text, release, true, archive)
      },
      async promote() {
        // 每次竞争后重读并验签。只可从已观察到的前一 ETag 前进。
        let previous = await current()
        const attempts = release.probe ? 1 : 8
        for (let attempt = 0; attempt < attempts; attempt++) {
          if (previous?.text === release.text) return
          const expected = previous ? { IfMatch: previous.etag } : { IfNoneMatch: '*' }
          try {
            await putText(path, release.text, 'application/json', revalidate, expected)
          } catch (error) { if (!contention(error)) throw error }
          previous = await current()
          if (previous?.text === release.text) return
        }
        throw new Error('S3 版本入口发生条件写竞争，请重新发布 ' + path)
      },
    }
  }
  return { prepare, close() { client.destroy() } }
}
