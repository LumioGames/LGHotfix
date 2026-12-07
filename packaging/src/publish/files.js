import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { constants, copyFile, link, lstat, mkdir, mkdtemp, open, readdir, rename, rm, rmdir, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

export function parseJson(text, description) {
  try { return JSON.parse(text) } catch {
    throw new Error(description + ' 不是有效的 JSON')
  }
}

export async function fileStatus(path) {
  try { return await lstat(path) } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

export async function fingerprint(path) {
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk)
    size += chunk.length
  }
  return { sha256: hash.digest('hex'), size }
}

export async function verifyObject(path, asset) {
  if (!(await lstat(path)).isFile()) throw new Error('资源不是普通文件 ' + path)
  const actual = await fingerprint(path)
  if (actual.sha256 !== asset.sha256 || actual.size !== asset.size) {
    throw new Error('资源长度或 SHA-256 不匹配 ' + path)
  }
}

export async function syncPath(path, directory = false) {
  // Windows 的 fsync 不能打开目录；文件本身仍须刷新到存储设备。
  if (directory && process.platform === 'win32') return
  const file = await open(path, 'r')
  try { await file.sync() } finally { await file.close() }
}

// 临时文件与目标在同一目录，硬链接保证已存在的不可变文件不会被覆盖。
export async function writeImmutable(path, fill, checkExisting) {
  if (await fileStatus(path)) { await checkExisting(path); return }
  const temp = join(dirname(path), '.update-' + randomUUID())
  try {
    await fill(temp)
    await syncPath(temp)
    try { await link(temp, path) } catch (error) {
      if (error.code !== 'EEXIST') throw error
      await checkExisting(path)
    }
    await syncPath(dirname(path), true)
  } finally { await rm(temp, { force: true }) }
}

export async function copyChecked(source, destination, asset) {
  await writeImmutable(destination, async temp => {
    await copyFile(source, temp, constants.COPYFILE_EXCL)
    await verifyObject(temp, asset)
  }, path => verifyObject(path, asset))
}

export async function writeNewFile(path, bytes, mode = 0o644) {
  const file = await open(path, 'wx', mode)
  try {
    await file.writeFile(bytes)
    await file.sync()
  } finally { await file.close() }
}

export async function replaceHead(path, text) {
  const temp = join(dirname(path), '.current-' + randomUUID())
  try {
    await writeNewFile(temp, text)
    await rename(temp, path)
    await syncPath(dirname(path), true)
  } finally { await rm(temp, { force: true }) }
}

// 产物目录可为新目录或调用方准备的空目录。失败只清理自己创建的暂存目录。
export async function buildDirectory(output, build) {
  const destination = resolve(output)
  await mkdir(dirname(destination), { recursive: true })
  const prior = await fileStatus(destination)
  if (prior && (!prior.isDirectory() || (await readdir(destination)).length)) {
    throw new Error('输出目录已存在且非空 ' + destination)
  }
  const stage = await mkdtemp(join(dirname(destination), '.update-package-'))
  try {
    const result = await build(stage)
    if (prior && process.platform === 'win32') await rmdir(destination)
    await rename(stage, destination)
    await syncPath(dirname(destination), true)
    return result
  } finally { await rm(stage, { recursive: true, force: true }) }
}

// 只在明确指定的源站根目录下逐段创建目录，拒绝指向根外的中间软链。
export async function makeMirrorDirectory(root, parts) {
  let parent = root
  for (const name of parts) {
    const path = join(parent, name)
    try {
      await mkdir(path)
      await syncPath(parent, true)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (!(await lstat(path)).isDirectory()) throw new Error('源站路径不是实际目录 ' + path)
    }
    parent = path
  }
  return parent
}

// 对素材只读一次源文件，先复制再计算摘要，避免素材在读取两次之间变化而签发错误对象。
export async function importSourceAsset(source, stage, signer) {
  const info = await stat(source)
  if (!info.isFile()) throw new Error('素材不是普通文件 ' + source)
  if (info.dev === signer.info.dev && info.ino === signer.info.ino) {
    throw new Error('签名私钥不能作为素材')
  }
  const objects = join(stage, 'objects')
  const temp = join(objects, '.source-' + randomUUID())
  try {
    await copyFile(source, temp, constants.COPYFILE_EXCL)
    const asset = await fingerprint(temp)
    if (asset.sha256 === signer.digest) throw new Error('签名私钥不能作为素材')
    const name = join(objects, asset.sha256)
    if (!(await fileStatus(name))) await rename(temp, name)
    return asset
  } finally { await rm(temp, { force: true }) }
}
