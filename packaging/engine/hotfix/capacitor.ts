import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { utf8Bytes } from '../../src/crypto-utils.js';
import { safeName } from '../../src/format.js';
import { scopePath } from '../../src/protocol.js';
import type { Scope } from '../../types.js';
import { ImageIntegrityFailure } from './business-boot.js';
import type { BusinessImage, BusinessMount } from './business-contract.js';
import type { AssetV2, HotfixOptions } from './contract.js';
import { bundledAssets, bundledObjectPath, requiredAssets, verifyManifest, verifyProbe } from './protocol.js';
import { uniqueObjects } from './scheduler.js';
import { decodeUtf8 } from './utf8.js';

const privateDirectories = ['DATA', 'LIBRARY', 'LIBRARY_NO_CLOUD'] as const;
type PrivateDirectory = typeof privateDirectories[number];
type Location<D> = { directory: D; path: string };
type Kind = 'file' | 'directory';

interface NativeFilesystem<D> {
  readFile(options: Location<D>): Promise<{ data: string | Blob }>;
  writeFile(options: Location<D> & { data: string }): Promise<unknown>;
  readdir(options: Location<D>): Promise<{ files: readonly { name: string; type: Kind }[] }>;
  mkdir(options: Location<D> & { recursive: boolean }): Promise<unknown>;
  rmdir?(options: Location<D> & { recursive: boolean }): Promise<unknown>;
  rename(options: { directory: D; toDirectory: D; from: string; to: string }): Promise<unknown>;
  getUri(options: Location<D>): Promise<{ uri: string }>;
}

/** Native Capacitor plugins, injected by the installed application. Binary I/O omits encoding. */
export interface CapacitorMountOptions<D extends PrivateDirectory = PrivateDirectory> {
  readonly platform: 'ios' | 'android';
  readonly directory: D;
  readonly filesystem: NativeFilesystem<NoInfer<D>>;
  readonly webView: {
    getServerBasePath(): Promise<{ path: string }>;
    setServerBasePath(options: { path: string }): Promise<unknown>;
  };
  /** Original application files, including index.html and the original client-bundle/ tree. */
  readonly shell: Readonly<Record<string, Uint8Array>>;
}

export interface CapacitorMount extends BusinessMount {
  readonly bundled: HotfixOptions['bundled'];
}

function snapshot(shell: CapacitorMountOptions['shell']) {
  const files = new Map<string, Uint8Array>();
  const names = new Map<string, string>();
  const hash = sha256.create();
  for (const name of Object.keys(shell).sort()) {
    const parts = name.split('/');
    if (!parts.every(safeName) || parts[0].toLowerCase() === 'hotfix' || !(shell[name] instanceof Uint8Array)) {
      throw new Error('Invalid Capacitor shell file ' + name);
    }
    // Reject directory/file collisions and case-only aliases on both filesystems.
    let parent = '';
    for (const part of parts) {
      const path = parent + part;
      const key = path.toLowerCase();
      const entry = path === name ? name : path + '/';
      if (names.has(key) && names.get(key) !== entry) throw new Error('Conflicting shell path ' + name);
      names.set(key, entry);
      parent = path + '/';
    }
    const bytes = new Uint8Array(shell[name]);
    files.set(name, bytes);
    hash.update(utf8Bytes(name + '\0')).update(sha256(bytes));
  }
  if (!files.has('index.html')) throw new Error('Capacitor shell requires index.html');
  return { files, fingerprint: bytesToHex(hash.digest()) };
}

function sameBytes(bytes: Uint8Array, expected: Uint8Array) {
  return bytes.length === expected.length && bytes.every((byte, index) => expected[index] === byte);
}

function base64(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

function nativePath(uri: string): string {
  // Android may return file:/..., iOS file:///.../. Never pass a URI to setServerBasePath.
  const match = /^file:(?:\/\/)?(\/[^?#]*)$/.exec(uri);
  if (!match || /%2f/i.test(match[1])) throw new Error('Expected a local file URI');
  const path = decodeURIComponent(match[1]).replace(/\/$/, '');
  if (/[\\\0]/.test(path) || path.slice(1).split('/').some(p => !p || p === '.' || p === '..')) {
    throw new Error('Invalid native directory path');
  }
  return path;
}

function directoryTree(files: Iterable<string>) {
  const directories = new Map<string, Map<string, Kind>>([['', new Map()]]);
  for (const file of files) {
    const parts = file.split('/');
    const name = parts.pop()!;
    let parent = '';
    for (const part of parts) {
      directories.get(parent)!.set(part, 'directory');
      parent += part + '/';
      if (!directories.has(parent)) directories.set(parent, new Map());
    }
    directories.get(parent)!.set(name, 'file');
  }
  return directories;
}

export function createCapacitorMount<D extends PrivateDirectory>(
  { platform, filesystem, webView, directory, shell }: CapacitorMountOptions<D>,
): CapacitorMount {
  if (platform !== 'ios' && platform !== 'android') throw new Error('Unsupported Capacitor platform');
  if (!privateDirectories.includes(directory)) throw new Error('A private application directory is required');
  const installed = snapshot(shell);
  function bundledFile(name: string) {
    const path = 'client-bundle/' + name;
    const bytes = installed.files.get(path);
    if (!bytes) throw new Error('Missing installed file ' + path);
    return new Uint8Array(bytes);
  }
  function parentOf(scope: Scope) {
    if (scope.target !== (platform === 'ios' ? 'ios-app-store' : 'google-play')) {
      throw new Error('Capacitor platform and target do not match');
    }
    return 'lg-hotfix/' + scopePath(scope) + '/' + installed.fingerprint;
  }
  const location = (path: string) => ({ directory, path });
  async function nativeRoot(path: string) {
    const home = nativePath((await filesystem.getUri(location(''))).uri);
    const root = nativePath((await filesystem.getUri(location(path))).uri);
    if (root !== home + '/' + path) throw new Error('Capacitor root outside the application directory');
    return root;
  }
  async function ensureParent(path: string) {
    let parent = '';
    for (const name of path.split('/')) {
      const { files } = await filesystem.readdir(location(parent));
      const existing = files.find(entry => entry.name === name);
      parent = parent ? parent + '/' + name : name;
      if (!existing) await filesystem.mkdir({ ...location(parent), recursive: false });
      else if (existing.type !== 'directory') throw new Error('Invalid Capacitor directory ' + parent);
    }
  }
  return {
    get bundled() {
      return {
        envelope: decodeUtf8(bundledFile('version.json')),
        manifestBytes: bundledFile('bundled-catalog.json'),
        read: (asset: AssetV2) => bundledFile(bundledObjectPath(asset)),
      };
    },
    async current(scope) {
      const parent = parentOf(scope);
      const loaded = (await webView.getServerBasePath()).path.replace(/\/$/, '');
      const hash = loaded.slice(-64);
      const rescue = loaded.endsWith('/installed/' + hash);
      const path = parent + (rescue ? '/installed/' : '/') + hash;
      if (!/^[a-f0-9]{64}$/.test(hash) || !loaded.endsWith('/' + path)) return null;
      if (rescue) {
        const catalog = installed.files.get('client-bundle/bundled-catalog.json');
        if (!catalog || bytesToHex(sha256(catalog)) !== hash) return null;
      }
      return loaded === await nativeRoot(path) ? hash : null;
    },
    async activate({ session, envelope, manifestBytes, manifestSha256, crypto, restoreInstalled, signal }: BusinessImage) {
      signal?.throwIfAborted();
      const rescue = restoreInstalled === true;
      const parent = parentOf(session.manifest) + (rescue ? '/installed' : '');
      const catalog = new Uint8Array(manifestBytes);
      const probe = await verifyProbe(envelope, session.manifest, crypto);
      if (probe.manifestSha256 !== manifestSha256) throw new Error('Capacitor image digest mismatch');
      const manifest = await verifyManifest(catalog, probe, crypto, false,
        session.manifest.assets.some(asset => asset.kind === 'bytecode'));
      // Both are normalized by verifyManifest. Sequence and release alone do not identify the same session.
      if (JSON.stringify(manifest) !== JSON.stringify(session.manifest)) {
        throw new Error('Capacitor session and signed catalog mismatch');
      }
      if (rescue && (envelope !== decodeUtf8(bundledFile('version.json')) ||
          !sameBytes(catalog, bundledFile('bundled-catalog.json')))) {
        throw new Error('Capacitor recovery image does not match the installed bundle');
      }
      const files = new Map<string, Uint8Array | AssetV2>(installed.files);
      files.set('hotfix/version.json', utf8Bytes(envelope));
      files.set('hotfix/bundled-catalog.json', catalog);
      // A rescue root is immutable even as the session's optional object cache changes.
      const assets = rescue ? [...requiredAssets(manifest), ...bundledAssets(manifest)] : manifest.assets;
      for (const asset of uniqueObjects(assets)) files.set('hotfix/' + bundledObjectPath(asset), asset);
      const directories = directoryTree(files.keys());

      async function check(root: string) {
        for (const [dir, expected] of directories) {
          const path = dir ? root + '/' + dir.slice(0, -1) : root;
          const listing = await filesystem.readdir(location(path));
          if (listing.files.length !== expected.size || listing.files.some(file => expected.get(file.name) !== file.type)) {
            throw new ImageIntegrityFailure('Capacitor directory mismatch ' + path);
          }
        }
        for (const [name, expected] of files) {
          signal?.throwIfAborted();
          const { data } = await filesystem.readFile(location(root + '/' + name));
          if (typeof data !== 'string') throw new Error('Expected native base64 file data');
          const binary = atob(data);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
          const matches = expected instanceof Uint8Array
            ? sameBytes(bytes, expected)
            : bytes.length === expected.size && await crypto.digest(bytes) === expected.sha256;
          if (!matches) throw new ImageIntegrityFailure('Capacitor image integrity mismatch ' + name);
        }
      }

      const root = parent + '/' + manifestSha256;
      await ensureParent(parent);
      const existing = (await filesystem.readdir(location(parent))).files.find(entry => entry.name === manifestSha256);
      if (existing && existing.type !== 'directory') throw new ImageIntegrityFailure('Invalid Capacitor image directory');
      if (!existing) {
        const stage = parent + '/stage-' + bytesToHex(globalThis.crypto.getRandomValues(new Uint8Array(16)));
        await filesystem.mkdir({ ...location(stage), recursive: false });
        try {
          for (const dir of directories.keys()) {
            if (dir) await filesystem.mkdir({ ...location(stage + '/' + dir.slice(0, -1)), recursive: false });
          }
          for (const [name, source] of files) {
            signal?.throwIfAborted();
            const path = location(stage + '/' + name);
            if (source instanceof Uint8Array) await filesystem.writeFile({ ...path, data: base64(source) });
            else {
              const handle = await session.resolve(source.id, { signal });
              try { await filesystem.writeFile({ ...path, data: base64(await handle.readBytes()) }); }
              finally { await handle.release(); }
            }
          }
          await check(stage);
          signal?.throwIfAborted();
          await filesystem.rename({ directory, toDirectory: directory, from: stage, to: root });
        } catch (error) {
          if (filesystem.rmdir) {
            try { await filesystem.rmdir({ ...location(stage), recursive: true }); }
            catch (cleanup) { throw new AggregateError([error, cleanup], 'Capacitor image staging and cleanup failed'); }
          }
          throw error;
        }
      }
      const path = await nativeRoot(root);
      await check(root);
      signal?.throwIfAborted();
      await webView.setServerBasePath({ path });
    },
  };
}
