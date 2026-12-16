import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCapacitorMount } from '../../packaging/src/hotfix/capacitor.js';

// A real private directory behind the native Filesystem base64 and WebView navigation contracts.
export async function device(t, platform, privateDirectory = 'DATA') {
  const home = await mkdtemp(join(tmpdir(), 'LG 模拟设备 '));
  t.after(() => rm(home, { recursive: true, force: true }));
  const installed = platform === 'ios' ? '/App.app/public' : 'public';
  const state = { loaded: installed, requests: [], renames: [], writes: [], reads: [] };
  const local = ({ path, directory }) => {
    assert.equal(directory, privateDirectory);
    assert.ok(!path.startsWith('/') && !path.split('/').includes('..'));
    return join(home, path);
  };
  const filesystem = {
    async mkdir(options) { await mkdir(local(options), { recursive: options.recursive }); },
    async rmdir(options) {
      const path = local(options);
      assert.match(basename(path), /^stage-[0-9a-f]{32}$/);
      await rm(path, { recursive: options.recursive });
    },
    async readdir(options) {
      const files = await readdir(local(options), { withFileTypes: true });
      return { files: files.map(file => ({ name: file.name, type: file.isDirectory() ? 'directory' : 'file' })) };
    },
    async readFile(options) {
      assert.equal(options.encoding, undefined);
      state.reads.push(options.path);
      return { data: await readFile(local(options), 'base64') };
    },
    async writeFile(options) {
      assert.equal(options.encoding, undefined);
      state.writes.push(options.path);
      await writeFile(local(options), options.data, 'base64');
      return { uri: pathToFileURL(local(options)).href };
    },
    async rename({ from, to, directory, toDirectory = directory }) {
      assert.equal(dirname(from), dirname(to));
      await rename(local({ path: from, directory }), local({ path: to, directory: toDirectory }));
      state.renames.push({ from, to, reads: [...state.reads] });
    },
    async getUri(options) {
      const uri = pathToFileURL(local(options)).href;
      return { uri: platform === 'ios' ? uri + '/' : uri.replace('file:///', 'file:/') };
    },
  };
  const webView = {
    async getServerBasePath() { return { path: state.loaded }; },
    async setServerBasePath({ path }) {
      assert.ok(path.startsWith(home + '/'));
      await readFile(join(path, 'index.html'));
      state.requests.push(path);
    },
    async persistServerBasePath() { assert.fail('a trial location must not survive a cold start'); },
  };
  const options = { platform, filesystem, webView, directory: privateDirectory };
  return { installed, state, home, options, mount: shell => createCapacitorMount({ ...options, shell }) };
}
