import { checkId, checkScope, objectPath, scopePath, validDataExtension, verifySignedPayload } from '../../src/protocol.js';
import { safeName } from '../../src/format.js';
import { utf8Bytes } from '../../src/crypto-utils.js';
import { decodeUtf8 } from './utf8.js';
export const MAX_PROBE_BYTES = 64 * 1024;
export const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
export const MAX_BYTECODE_BYTES = 1024 * 1024;
export const BYTECODE_TARGETS = Object.freeze(['web', 'lumio', 'ios-app-store', 'google-play', 'pc-direct', 'wechat']);
export function versionPath(scope) {
    return 'channels/' + scopePath(scope) + '/version.json';
}
export function manifestPath(hash) {
    objectPath(hash);
    return 'manifests/' + hash + '.json';
}
export function bundledObjectPath(asset) {
    objectPath(asset.sha256);
    if (!validExtension(asset.kind, asset.type, asset.ext))
        throw new Error('Invalid bundled object extension');
    return 'objects/' + asset.sha256.slice(0, 2) + '/' + asset.sha256 + '.' + asset.ext;
}
function record(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new TypeError('Expected a record');
}
function integer(value, label) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
        throw new Error('Invalid ' + label);
}
function programVersion(value) {
    if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}$/.test(value)) {
        throw new Error('Invalid program version ' + String(value));
    }
    const parts = value.split('.').map(Number);
    if (!parts.every(Number.isSafeInteger))
        throw new Error('Invalid program version ' + value);
    return parts;
}
export function compareProgramVersions(a, b) {
    const left = programVersion(a);
    const right = programVersion(b);
    return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}
function identity(value, scope) {
    checkScope(value);
    const { format, app, target, channel, abi, sequence, release } = value;
    if (format !== 2)
        throw new Error('Expected format 2');
    if (scope && scopePath(value) !== scopePath(scope))
        throw new Error('Release scope mismatch');
    integer(sequence, 'release sequence');
    if (typeof release !== 'string' || !release.trim())
        throw new Error('Missing release label');
    return { format: 2, app, target, channel, abi, sequence, release };
}
export async function verifyProbe(text, scope, crypto) {
    if (typeof text !== 'string' || text.length > MAX_PROBE_BYTES || utf8Bytes(text).length > MAX_PROBE_BYTES) {
        throw new Error('Invalid probe size');
    }
    const value = await verifySignedPayload(text, crypto);
    record(value);
    const header = identity(value, scope);
    const { minProgramVersion, manifestSize, manifestSha256 } = value;
    if (typeof minProgramVersion !== 'string')
        throw new Error('Missing minimum program version');
    programVersion(minProgramVersion);
    integer(manifestSize, 'manifest size');
    if (!manifestSize || manifestSize > MAX_MANIFEST_BYTES)
        throw new Error('Invalid manifest size');
    if (typeof manifestSha256 !== 'string')
        throw new Error('Missing manifest SHA-256');
    objectPath(manifestSha256);
    return Object.freeze({ ...header, minProgramVersion, manifestSize, manifestSha256 });
}
function groupsOf(value, requireComplete) {
    record(value);
    const groups = Object.create(null);
    for (const [name, group] of Object.entries(value)) {
        if (!safeName(name))
            throw new Error('Invalid group name ' + name);
        record(group);
        if (requireComplete && !['order', 'bundled', 'evictable'].every(key => Object.hasOwn(group, key))) {
            throw new Error('Missing normalized group fields ' + name);
        }
        const { policy, order = 0, bundled = false, evictable = policy !== 'required' } = group;
        if (policy !== 'required' && policy !== 'preload' && policy !== 'on-demand')
            throw new Error('Invalid policy ' + name);
        integer(order, 'group order');
        if (typeof bundled !== 'boolean' || typeof evictable !== 'boolean')
            throw new Error('Invalid group flags ' + name);
        groups[name] = Object.freeze({ policy, order, bundled, evictable });
    }
    return Object.freeze(groups);
}
function validExtension(kind, type, ext) {
    if (kind === 'data')
        return validDataExtension(type, ext);
    if (kind === 'bytecode')
        return type === 'application/vnd.lumio.lgbc' && ext === 'lgbc';
    return kind === 'script' && type === 'text/javascript' && ext === 'mjs';
}
function validateAsset(value, groups, code) {
    record(value);
    const { id, group, kind, type, ext, sha256, size, deps } = value;
    if (typeof group !== 'string' || !Object.hasOwn(groups, group))
        throw new Error('Unknown asset group ' + String(group));
    if (kind !== 'data' && kind !== 'script' && kind !== 'bytecode')
        throw new Error('Invalid asset kind');
    if (kind !== 'data' && (kind !== code || group !== 'boot' || groups.boot.policy !== 'required')) {
        const label = kind === 'script' ? 'Script' : 'Bytecode';
        throw new Error(label + ' requires an authorized target and required boot group');
    }
    checkId(id, kind === 'script' && typeof id === 'string' && id.endsWith('.mjs'));
    if (typeof type !== 'string' || typeof ext !== 'string' || !validExtension(kind, type, ext)) {
        throw new Error('Invalid asset MIME or extension ' + id);
    }
    integer(size, 'asset size ' + id);
    if (kind === 'bytecode' && (!size || size > MAX_BYTECODE_BYTES))
        throw new Error('Invalid bytecode size ' + id);
    if (typeof sha256 !== 'string')
        throw new Error('Missing asset SHA-256 ' + id);
    objectPath(sha256);
    if (!Array.isArray(deps) || !deps.every(dep => typeof dep === 'string') || new Set(deps).size !== deps.length) {
        throw new Error('Invalid dependencies ' + id);
    }
    return Object.freeze({ id, group, deps: Object.freeze([...deps]), kind, type, ext, size, sha256 });
}
export function validateManifestV2(value, scope, allowScripts = false, allowBytecode = false) {
    return parseManifest(value, scope, allowScripts, allowBytecode, false);
}
function parseManifest(value, scope, allowScripts, allowBytecode, requireComplete) {
    record(value);
    const header = identity(value, scope);
    const groups = groupsOf(value.groups, requireComplete);
    if (!Array.isArray(value.assets))
        throw new Error('Missing assets');
    // A target authorizes at most one code format, even if both switches are on.
    let code;
    if (allowScripts === true && (header.target === 'unity-windows' || header.target === 'unity-android-direct'))
        code = 'script';
    else if (allowBytecode === true && BYTECODE_TARGETS.includes(header.target))
        code = 'bytecode';
    const assets = value.assets.map(entry => validateAsset(entry, groups, code));
    const ids = new Set();
    const objects = new Map();
    let total = 0;
    let hasBytecode = false;
    for (const asset of assets) {
        if (asset.kind === 'bytecode') {
            if (hasBytecode)
                throw new Error('Multiple bytecode entries');
            hasBytecode = true;
        }
        if (ids.has(asset.id))
            throw new Error('Duplicate asset ID ' + asset.id);
        ids.add(asset.id);
        const shared = objects.get(asset.sha256);
        if (shared) {
            if (shared.size !== asset.size || shared.ext !== asset.ext || shared.type !== asset.type || shared.kind !== asset.kind) {
                throw new Error('Conflicting physical attributes ' + asset.id);
            }
        }
        else {
            total += asset.size;
            integer(total, 'total object size');
            objects.set(asset.sha256, asset);
        }
    }
    const manifest = Object.freeze({ ...header, groups, assets: Object.freeze(assets) });
    assetClosure(manifest, ids);
    return manifest;
}
export async function verifyManifest(bytes, probe, crypto, allowScripts = false, allowBytecode = false) {
    if (bytes.byteLength !== probe.manifestSize || bytes.byteLength > MAX_MANIFEST_BYTES)
        throw new Error('Manifest size mismatch');
    // A host may hold another view. Hash and decode the same private snapshot.
    const snapshot = new Uint8Array(bytes);
    if (await crypto.digest(snapshot) !== probe.manifestSha256)
        throw new Error('Manifest SHA-256 mismatch');
    const wire = JSON.parse(decodeUtf8(snapshot));
    const manifest = parseManifest(wire, probe, allowScripts, allowBytecode, true);
    if (manifest.sequence !== probe.sequence || manifest.release !== probe.release)
        throw new Error('Manifest identity mismatch');
    return manifest;
}
/** Iterative post-order traversal works for long, valid asset chains as well as branching graphs. */
export function assetClosure(manifest, ids) {
    const index = new Map(manifest.assets.map(asset => [asset.id, asset]));
    const complete = new Set();
    const active = new Set();
    const result = [];
    for (const root of ids) {
        const stack = [{ id: root, next: 0 }];
        while (stack.length) {
            const frame = stack[stack.length - 1];
            if (complete.has(frame.id)) {
                stack.pop();
                continue;
            }
            const asset = index.get(frame.id);
            if (!asset)
                throw new Error('Unknown asset dependency ' + frame.id);
            active.add(frame.id);
            if (frame.next < asset.deps.length) {
                const dep = asset.deps[frame.next++];
                if (active.has(dep))
                    throw new Error('Cyclic asset dependency ' + [...active, dep].join(' -> '));
                stack.push({ id: dep, next: 0 });
            }
            else {
                active.delete(frame.id);
                complete.add(frame.id);
                result.push(asset);
                stack.pop();
            }
        }
    }
    return result;
}
export function requiredAssets(manifest) {
    return assetClosure(manifest, manifest.assets.filter(asset => manifest.groups[asset.group].policy === 'required').map(asset => asset.id));
}
export function bundledAssets(manifest) {
    return assetClosure(manifest, manifest.assets.filter(asset => manifest.groups[asset.group].bundled).map(asset => asset.id));
}
