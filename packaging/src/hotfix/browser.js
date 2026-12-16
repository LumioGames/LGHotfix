import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { assetBaseUrl } from '../../src/asset-base.js';
import { acquireRuntimeLock, acquireWebLock } from '../../src/cache-lifecycle.js';
import { objectPath } from '../../src/protocol.js';
import { bundledObjectPath, manifestPath, MAX_MANIFEST_BYTES, MAX_PROBE_BYTES, versionPath } from './protocol.js';
import { decodeUtf8 } from './utf8.js';
import { InvalidBytes, openHotfixStore, WriterSuperseded } from './browser-store.js';
const CHUNK_BYTES = 256 * 1024;
async function stream(response, signal, accept) {
    signal?.throwIfAborted();
    const reader = response.body?.getReader();
    if (!reader)
        return;
    let closing;
    const cancel = () => { closing ??= reader.cancel().catch(() => { }); };
    signal?.addEventListener('abort', cancel, { once: true });
    try {
        while (true) {
            const part = await reader.read();
            signal?.throwIfAborted();
            if (part.done)
                break;
            await accept(part.value);
        }
    }
    catch (error) {
        cancel();
        throw error;
    }
    finally {
        signal?.removeEventListener('abort', cancel);
        await closing;
        reader.releaseLock();
    }
}
async function cancelBody(response) {
    if (!response.bodyUsed)
        await response.body?.cancel().catch(() => { });
}
async function metadata(response, limit, signal) {
    if (response.status !== 200 || response.headers.has('content-range')) {
        await cancelBody(response);
        throw new Error('Hotfix metadata HTTP ' + response.status);
    }
    const parts = [];
    let size = 0;
    try {
        await stream(response, signal, bytes => {
            size += bytes.length;
            if (size > limit)
                throw new Error('Hotfix metadata exceeds size limit');
            parts.push(bytes);
        });
    }
    finally {
        await cancelBody(response);
    }
    const result = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
        result.set(part, offset);
        offset += part.length;
    }
    return result;
}
function strongETag(value) {
    return value && /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(value) ? value : null;
}
function rangeEnd(response, stage, size) {
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') ?? '');
    if (!stage.length || !stage.etag || strongETag(response.headers.get('etag')) !== stage.etag || !match ||
        Number(match[1]) !== stage.length || Number(match[3]) !== size)
        throw new InvalidBytes('Invalid resume response');
    const end = Number(match[2]);
    if (!Number.isSafeInteger(end) || end < stage.length || end >= size)
        throw new InvalidBytes('Invalid resume extent');
    return end + 1;
}
async function download(store, key, asset, stage, request, { signal, onProgress }) {
    let hash = sha256.create();
    let response;
    try {
        const headers = new Headers();
        if (stage.length) {
            if (!stage.etag || !strongETag(stage.etag) || stage.length > asset.size)
                throw new InvalidBytes('Invalid stored resume size');
            await store.scan(key, stage, bytes => { signal?.throwIfAborted(); hash.update(bytes); });
            if (bytesToHex(hash.clone().digest()) !== stage.prefixHash)
                throw new InvalidBytes('Stored prefix SHA-256 mismatch');
            headers.set('Range', 'bytes=' + stage.length + '-');
            headers.set('If-Range', stage.etag);
        }
        signal?.throwIfAborted();
        response = await request(headers, signal);
        const { status } = response;
        if (status !== 200 && status !== 206 && status !== 416)
            throw new Error('Hotfix object HTTP ' + status);
        const encoding = response.headers.get('content-encoding')?.toLowerCase();
        if ((encoding && encoding !== 'identity') || /^multipart\/byteranges\b/i.test(response.headers.get('content-type') ?? '')) {
            throw new InvalidBytes('Expected a single identity object representation');
        }
        if (status === 416) {
            const range = response.headers.get('content-range');
            if (!stage.length || stage.length !== asset.size || range !== 'bytes */' + asset.size ||
                (response.headers.has('etag') && strongETag(response.headers.get('etag')) !== stage.etag)) {
                throw new InvalidBytes('Unsatisfied object range');
            }
            onProgress?.(stage.length);
        }
        else {
            const end = status === 206 ? rangeEnd(response, stage, asset.size) : asset.size;
            if (status === 200) {
                if (response.headers.has('content-range'))
                    throw new InvalidBytes('Unexpected partial representation in full response');
                // If-Range may legitimately produce a full replacement representation.
                if (stage.length) {
                    hash = sha256.create();
                    Object.assign(stage, { count: 0, length: 0, prefixHash: bytesToHex(hash.clone().digest()) });
                    stage.etag = strongETag(response.headers.get('etag'));
                    await store.save(key, stage);
                }
                else
                    stage.etag = strongETag(response.headers.get('etag'));
            }
            else
                onProgress?.(stage.length);
            const contentLength = response.headers.get('content-length');
            if (contentLength !== null && (!/^\d+$/.test(contentLength) || Number(contentLength) !== end - stage.length)) {
                throw new InvalidBytes('Unexpected object Content-Length');
            }
            await stream(response, signal, async (packet) => {
                if (packet.length > end - stage.length)
                    throw new InvalidBytes('Object exceeds response extent');
                for (let offset = 0; offset < packet.length; offset += CHUNK_BYTES) {
                    signal?.throwIfAborted();
                    // Copy the slice so IndexedDB never clones a much larger backing buffer.
                    const chunk = new Uint8Array(packet.subarray(offset, offset + CHUNK_BYTES));
                    hash.update(chunk);
                    stage.count++;
                    stage.length += chunk.length;
                    stage.prefixHash = bytesToHex(hash.clone().digest());
                    await store.save(key, stage, chunk);
                    onProgress?.(stage.length);
                    signal?.throwIfAborted();
                }
            });
        }
        signal?.throwIfAborted();
        if (stage.length !== asset.size)
            throw new Error('Incomplete hotfix object');
        if (bytesToHex(hash.digest()) !== asset.sha256)
            throw new InvalidBytes('Object SHA-256 mismatch');
        await store.finish(key, stage);
    }
    catch (error) {
        await store.abandon(key, stage, error instanceof InvalidBytes);
        throw error;
    }
    finally {
        if (response)
            await cancelBody(response);
    }
}
export function createWebHotfixHost(options) {
    return browserHost(options, false);
}
/** A business journal must never overwrite an ordinary signed resource head. */
export function createWebBusinessHost(options) {
    return browserHost(options, true);
}
/** Read the immutable client-bundle that belongs to this installed shell. */
export async function readWebBundle(directory = './client-bundle/', fetchImpl = globalThis.fetch) {
    const page = new URL(globalThis.location.href);
    const root = new URL(directory, page);
    if (root.protocol !== page.protocol || root.host !== page.host || !root.host || root.username || root.password ||
        root.hash || root.search || !['http:', 'https:', 'capacitor:'].includes(root.protocol)) {
        throw new Error('Expected a same-origin client bundle directory');
    }
    if (!root.pathname.endsWith('/'))
        root.pathname += '/';
    const read = async (path, limit) => metadata(await fetchImpl(new URL(path, root).href, { cache: 'no-store', redirect: 'error', credentials: 'same-origin' }), limit);
    const [probe, manifestBytes] = await Promise.all([
        read('version.json', MAX_PROBE_BYTES), read('bundled-catalog.json', MAX_MANIFEST_BYTES),
    ]);
    return { envelope: decodeUtf8(probe), manifestBytes, read: asset => read(bundledObjectPath(asset), asset.size) };
}
function browserHost({ baseUrl, databaseName = 'game-update-kit-hotfix', fetch: fetchImpl = globalThis.fetch, singleRuntime }, business) {
    const base = assetBaseUrl(baseUrl);
    if (typeof fetchImpl !== 'function')
        throw new Error('Hotfix host requires fetch');
    let locks;
    try {
        locks = globalThis.navigator?.locks;
    }
    catch { /* Restricted frame. */ }
    if (typeof locks?.request !== 'function')
        locks = undefined;
    // Uncoordinated frames cannot participate in a locked database's safe point.
    const name = JSON.stringify([business ? 'game-update-kit/business/1' : 'game-update-kit/hotfix/2', databaseName, locks ? 'locked' : 'isolated']);
    const store = openHotfixStore(name);
    function request(path, cache, signal, headers) {
        return fetchImpl(base + path, { method: 'GET', cache, redirect: 'error', credentials: 'omit', signal, headers });
    }
    const manager = locks;
    return {
        async acquireBoot(scope) {
            if (!business)
                throw new Error('Business boot requires createWebBusinessHost');
            const key = JSON.stringify([name, 'boot', scope]);
            if (!manager && singleRuntime !== true)
                throw new Error('Web Locks unavailable for multi-context business boot');
            const release = manager ? await acquireWebLock(manager, key, 'exclusive') : await acquireRuntimeLock(key, 'exclusive');
            if (!release)
                throw new Error('Business boot busy');
            return release;
        },
        async readVersion(scope, signal) {
            const bytes = await metadata(await request(versionPath(scope), 'no-cache', signal), MAX_PROBE_BYTES, signal);
            return decodeUtf8(bytes);
        },
        async readManifest(hash, size, signal) {
            if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_MANIFEST_BYTES)
                throw new Error('Invalid manifest size');
            const bytes = await metadata(await request(manifestPath(hash), 'no-store', signal), size, signal);
            if (bytes.length !== size)
                throw new Error('Incomplete manifest');
            return bytes;
        },
        readHead: store.readHead,
        swapHead: store.swapHead,
        readCachedManifest: store.readCachedManifest,
        writeCachedManifest: store.writeCachedManifest,
        hasObject: store.hasObject,
        verifyObject: store.hasObject,
        readObject: store.readObject,
        invalidateObject: store.invalidateObject,
        async obtainObject(scope, asset, options) {
            const key = [scope, asset.sha256];
            const path = objectPath(asset.sha256);
            const run = async () => {
                options.signal?.throwIfAborted();
                if (await store.hasObject(scope, asset)) {
                    options.onProgress?.(asset.size);
                    return;
                }
                try {
                    const stage = await store.begin(key, asset.size, !!manager);
                    await download(store, key, asset, stage, (headers, signal) => request(path, 'no-store', signal, headers), options);
                }
                catch (error) {
                    if (!(error instanceof WriterSuperseded) || !await store.hasObject(scope, asset))
                        throw error;
                    options.signal?.throwIfAborted();
                    options.onProgress?.(asset.size);
                }
            };
            if (manager)
                await manager.request(JSON.stringify([name, ...key]), { mode: 'exclusive', signal: options.signal }, run);
            else
                await run();
        },
        maintenance: manager ? {
            acquire: (scope, mode) => acquireWebLock(manager, JSON.stringify([name, scope]), mode),
            sweep: store.sweep,
        } : undefined,
    };
}
