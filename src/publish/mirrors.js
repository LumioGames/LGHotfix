import { mkdir, open, readFile, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { currentPath, objectPath, scopePath } from '../protocol.js'
import { copyChecked, fileStatus, makeMirrorDirectory, parseJson, replaceHead, writeImmutable, writeNewFile } from './files.js'
import { openRelease } from './archive.js'
import { checkPublished } from './published.js'
import { openS3Origin } from './s3.js'

// 锁放在镜像所处文件系统上。SQLite 的 OS 文件锁在进程崩溃时自动释放。
// 同一文件系统的全部发布者须能共享这些锁，静态站仅对外暴露三个资源前缀。
async function lockMirror(root) {
  const { DatabaseSync } = await import('node:sqlite')
  const control = join(root, '.update-kit-publish')
  await mkdir(control, { recursive: true, mode: 0o700 })
  if (!(await fileStatus(control)).isDirectory()) throw new Error('控制目录不能是软链 ' + control)
  const path = join(control, 'lock.sqlite')
  try {
    const handle = await open(path, 'wx', 0o600)
    await handle.close()
  } catch (error) { if (error.code !== 'EEXIST') throw error }
  if (!(await fileStatus(path)).isFile()) throw new Error('锁不是普通文件 ' + path)
  const db = new DatabaseSync(path)
  try { db.exec('PRAGMA busy_timeout=10000; BEGIN EXCLUSIVE') } catch (error) {
    db.close()
    throw new Error('无法取得发布锁 ' + root + ' (' + error.message + ')')
  }
  return db
}

async function validateHead(path, release, historical) {
  const info = await fileStatus(path)
  if (!info) return null
  if (!info.isFile()) throw new Error('版本入口不是普通文件 ' + path)
  const text = await readFile(path, 'utf8')
  await checkPublished(text, release, historical, path)
  return text
}

async function prepareDestination(root, release) {
  const parts = scopePath(release.manifest).split('/')
  const archive = await makeMirrorDirectory(root, ['releases', ...parts])
  await makeMirrorDirectory(root, ['channels', ...parts])
  await makeMirrorDirectory(root, ['objects'])
  const head = join(root, currentPath(release.manifest))
  const saved = join(archive, release.manifest.sequence + '.json')
  const previous = await validateHead(head, release, false)
  await validateHead(saved, release, true)
  return {
    async stage() {
      for (const asset of release.objects) {
        const relative = objectPath(asset.sha256)
        await copyChecked(join(release.directory, relative), join(root, relative), asset)
      }
      await writeImmutable(saved, temp => writeNewFile(temp, release.text), path => validateHead(path, release, true))
      await validateHead(saved, release, true)
    },
    async promote() {
      if (previous !== release.text) await replaceHead(head, release.text)
    },
  }
}

async function originsFrom(file) {
  if (!file) return []
  const origins = parseJson(await readFile(file, 'utf8'), '发布源站配置')
  if (!Array.isArray(origins) || !origins.length) throw new Error('源站配置应为非空数组')
  return origins.map(origin => {
    if (origin?.type === 's3') return origin
    if (origin?.type !== 'directory' || typeof origin.path !== 'string' || !origin.path ||
        Object.keys(origin).some(key => !['type', 'path'].includes(key))) {
      throw new Error('不支持的源站类型或源目录配置')
    }
    return { type: 'directory', path: resolve(dirname(file), origin.path) }
  })
}

export async function publishRelease(directory, keyringPath, mirrors = [], originsPath) {
  const keys = parseJson(await readFile(keyringPath, 'utf8'), '发布公钥集')
  const release = await openRelease(directory, keys)
  const origins = [...mirrors.map(path => ({ type: 'directory', path })), ...await originsFrom(originsPath)]
  if (!origins.length) throw new Error('发布至少需要一个镜像目录或对象存储源站')
  const roots = new Set()
  const cloud = []
  const destinations = []
  const locks = []
  try {
    for (const origin of origins) {
      if (origin.type === 's3') cloud.push(await openS3Origin(origin))
      else {
        await mkdir(origin.path, { recursive: true })
        roots.add(await realpath(resolve(origin.path)))
      }
    }
    // 一致的加锁顺序使两次交叉发布不会互相占住对方的镜像。
    for (const root of [...roots].sort()) locks.push(await lockMirror(root))
    // 目录锁已持有。先切仍有竞争可能的桶，再推进这些目录。
    for (const origin of cloud) destinations.push(await origin.prepare(release))
    for (const root of roots) destinations.push(await prepareDestination(root, release))
    for (const destination of destinations) await destination.stage()
    // 两个独立源的这个短窗口不能封装为同一个文件系统事务。
    // 再次发布相同的签名版本可完成未切换的镜像。
    for (const destination of destinations) await destination.promote()
    return release.manifest
  } finally {
    for (const lock of locks.reverse()) lock.close()
    for (const origin of cloud) origin.close()
  }
}
