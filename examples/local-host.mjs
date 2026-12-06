import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// 一个可重开的本地设备缓存，示范引擎在 IndexedDB、小游戏文件系统之外如何绑定 Store。
export function deviceStore(path) {
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE IF NOT EXISTS heads (scope TEXT PRIMARY KEY, value TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS blobs (scope TEXT, hash TEXT, value BLOB NOT NULL, PRIMARY KEY (scope, hash))')
  const getHead = db.prepare('SELECT value FROM heads WHERE scope=?')
  const addHead = db.prepare('INSERT OR IGNORE INTO heads VALUES (?,?)')
  const changeHead = db.prepare('UPDATE heads SET value=? WHERE scope=? AND value=?')
  const getBlob = db.prepare('SELECT value FROM blobs WHERE scope=? AND hash=?')
  const putBlob = db.prepare('INSERT OR REPLACE INTO blobs VALUES (?,?,?)')
  return {
    async readHead(scope) { return getHead.get(scope)?.value ?? null },
    async swapHead(scope, expected, next) {
      const write = expected === null ? addHead.run(scope, next) : changeHead.run(next, scope, expected)
      return write.changes === 1
    },
    async readBlob(scope, hash) { return getBlob.get(scope, hash)?.value ?? null },
    async writeBlob(scope, hash, bytes) { putBlob.run(scope, hash, bytes) },
    close() { db.close() },
  }
}

// 仅在回环地址提供公开的静态路径。offline 和 damaged 复现源站故障。
export async function localOrigin(root, currentPath) {
  const state = { offline: false, damaged: null, requests: [] }
  const server = createServer(async (req, res) => {
    const path = req.url.slice(1)
    state.requests.push(path)
    if (path !== currentPath && path !== 'build.json' && !/^objects\/[0-9a-f]{64}$/.test(path)) {
      res.writeHead(404).end()
      return
    }
    if (state.offline) { res.writeHead(503).end(); return }
    try {
      const bytes = await readFile(join(root, path))
      if (path === state.damaged) bytes[0] ^= 1
      res.writeHead(200, { 'Content-Type': path.endsWith('.json') ? 'application/json' : 'application/octet-stream' }).end(bytes)
    } catch (error) { res.writeHead(error.code === 'ENOENT' ? 404 : 500).end() }
  })
  await new Promise((ok, fail) => {
    server.once('error', fail)
    server.listen(0, '127.0.0.1', ok)
  })
  return {
    url: 'http://127.0.0.1:' + server.address().port + '/', state,
    async close() {
      await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve())
        server.closeAllConnections()
      })
    },
  }
}
