import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export async function miniFiles(t, { managed = false, replace = true } = {}) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'mini-store-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const storage = new Map([['game.save', 'untouched']]);
  const writes = [];
  const call = (o, operation) => operation().then((value) => o.success(value ?? {}), (e) => o.fail(e));
  const system = {
    mkdir: (o) => call(o, () => fs.mkdir(o.dirPath, { recursive: o.recursive })),
    readFile: (o) => call(o, async () => ({ data: await fs.readFile(o.filePath) })),
    writeFile: (o) => call(o, async () => { writes.push(o.filePath); await fs.writeFile(o.filePath, new Uint8Array(o.data)); }),
    rename: (o) => call(o, () => fs.rename(o.oldPath, o.newPath)),
    unlink: (o) => call(o, () => fs.unlink(o.filePath)),
  };
  const api = {
    env: { USER_DATA_PATH: root }, getFileSystemManager: () => system,
    getStorageSync: (key) => storage.has(key) ? storage.get(key) : '',
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    setStorageSync: (key, value) => { storage.set(key, value); },
  };
  if (managed) {
    system.readdir = o => call(o, async () => ({ files: await fs.readdir(o.dirPath) }));
    system.stat = o => call(o, async () => ({ stats: await fs.stat(o.path) }));
    api.removeStorageSync = key => { storage.delete(key); };
  }
  if (!replace) {
    const rename = system.rename;
    system.rename = o => fs.stat(o.newPath).then(
      () => o.fail({ errno: 1301005, errMsg: 'rename:fail' }), () => rename(o),
    );
  }
  return { system, api, storage, writes, root };
}
