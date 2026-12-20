import { platformPolicy } from '../../src/program.js';
import { scopePath } from '../../src/protocol.js';
import { CLIENT_VERIFY_TOKEN } from './internal.js';
import { assetClosure, bundledAssets, compareProgramVersions, requiredAssets, verifyManifest, verifyProbe } from './protocol.js';
import { afterDrain, ObjectScheduler, SharedOperation } from './scheduler.js';
import { createSession } from './session.js';
class ObjectIntegrityError extends Error {
}
function newer(a, b) {
    const x = a.probe, y = b.probe;
    if (x.sequence !== y.sequence)
        return x.sequence > y.sequence ? a : b;
    if (x.manifestSha256 !== y.manifestSha256 || x.manifestSize !== y.manifestSize ||
        x.release !== y.release || x.minProgramVersion !== y.minProgramVersion) {
        throw new Error('Conflicting release for sequence ' + x.sequence);
    }
    return a;
}
function checkChannel(scope, approved) {
    const selfDistributed = scope.target === 'unity-windows' || scope.target === 'unity-android-direct';
    const delivery = selfDistributed ? 'opt-in' : platformPolicy(scope.target).assets;
    if (delivery === 'platform' || (delivery === 'opt-in' && !approved)) {
        throw new Error('Asset delivery is not authorized for ' + scope.target);
    }
}
export function createHotfixClient(options) {
    const { host, crypto, bundled, programVersion } = options;
    const scope = Object.freeze({ ...options.scope });
    const key = scopePath(scope);
    const allowScripts = options.allowScripts === true;
    const allowBytecode = options.allowBytecode === true;
    const approved = options.approvedAssets === true;
    const bundledEnvelope = bundled.envelope;
    const bundledBytes = new Uint8Array(bundled.manifestBytes);
    const maintenance = host.maintenance;
    const parse = async (envelope) => ({ envelope, probe: await verifyProbe(envelope, scope, crypto) });
    let bundle;
    function openBundle() {
        if (!bundle)
            bundle = (async () => {
                const release = await parse(bundledEnvelope);
                const manifest = await verifyManifest(bundledBytes, release.probe, crypto, allowScripts, allowBytecode);
                const files = new Map(bundledAssets(manifest).map(a => [a.sha256, a]));
                return { release, manifest, files };
            })().catch(error => { bundle = undefined; throw error; });
        return bundle;
    }
    async function checked(asset, raw) {
        if (!ArrayBuffer.isView(raw) || Object.prototype.toString.call(raw) !== '[object Uint8Array]' ||
            raw.byteLength !== asset.size)
            throw new ObjectIntegrityError('Object integrity: size mismatch for ' + asset.id);
        const copy = new Uint8Array(raw);
        if (await crypto.digest(copy) !== asset.sha256)
            throw new ObjectIntegrityError('Object SHA-256 mismatch for ' + asset.id);
        return copy;
    }
    function objectAccess(files) {
        const verified = new Map();
        const read = async (a) => {
            const local = files.get(a.sha256);
            try {
                const raw = local
                    ? await bundled.read(local)
                    : await host.readObject.call(host, key, a, CLIENT_VERIFY_TOKEN);
                return await checked(a, raw);
            }
            catch (error) {
                verified.delete(a.sha256);
                if (!local)
                    await host.invalidateObject(key, a);
                throw error;
            }
        };
        async function inspect(a, local) {
            if (local && bundled.verify)
                return bundled.verify(local);
            if (!local) {
                if (host.verifyObject)
                    return host.verifyObject(key, a);
                if (!await host.hasObject(key, a))
                    return false;
                if (verified.get(a.sha256) === a.size)
                    return true;
            }
            await read(a);
            return true;
        }
        const inspections = new Map();
        async function available(a, preparing) {
            const local = files.get(a.sha256);
            if (local && local.size !== a.size)
                return false;
            const pending = inspections.get(a.sha256);
            if (pending)
                return pending;
            if ((local || host.verifyObject) && verified.get(a.sha256) === a.size)
                return true;
            // A web bundle reader may fetch. A status poll can join an existing preparation.
            if (local && !preparing && !bundled.verify)
                return false;
            const inspection = Promise.resolve().then(() => inspect(a, local)).then(ready => {
                if (ready)
                    verified.set(a.sha256, a.size);
                else
                    verified.delete(a.sha256);
                return ready;
            }).finally(() => { inspections.delete(a.sha256); });
            inspections.set(a.sha256, inspection);
            return inspection;
        }
        const has = async (a) => {
            try {
                return await available(a, false);
            }
            catch (error) {
                if (error instanceof ObjectIntegrityError || (error instanceof Error &&
                    (error.name === 'NotFoundError' || ('code' in error && error.code === 'ENOENT'))))
                    return false;
                throw error;
            }
        };
        const uri = async (a) => {
            const local = files.get(a.sha256);
            if (local)
                return bundled.uri?.(local);
            const getUri = host.objectUri;
            if (!getUri)
                return undefined;
            return getUri.call(host, key, a, verified.get(a.sha256) === a.size ? CLIENT_VERIFY_TOKEN : undefined);
        };
        const scheduler = new ObjectScheduler(async (a, request) => {
            if (!await available(a, true)) {
                if (files.has(a.sha256))
                    throw new Error('Bundled object integrity mismatch for ' + a.id);
                request.signal?.throwIfAborted();
                await host.obtainObject(key, a, request);
                verified.set(a.sha256, a.size);
            }
        });
        return { has, read, uri, scheduler };
    }
    async function cachedManifest(probe) {
        const bytes = await host.readCachedManifest(key, probe.manifestSha256);
        if (!bytes)
            return;
        try {
            return await verifyManifest(bytes, probe, crypto, allowScripts, allowBytecode);
        }
        catch {
            return;
        } // A corrupt cache entry can be replaced using the signed immutable address.
    }
    let pinned;
    let starting;
    async function boot(flight) {
        checkChannel(scope, approved);
        const signal = flight.controller.signal;
        const lease = await maintenance?.acquire(key, 'shared');
        if (maintenance && typeof lease !== 'function')
            throw new Error('Missing shared cache lease');
        let handedOff = false;
        let scheduler;
        const release = async () => {
            try {
                await scheduler?.drain();
            }
            finally {
                await lease?.();
            }
        };
        try {
            signal.throwIfAborted();
            const base = await openBundle();
            const access = objectAccess(base.files);
            scheduler = access.scheduler;
            let head = await host.readHead(key);
            const remote = await parse(await host.readVersion(scope, signal));
            for (;;) {
                signal.throwIfAborted();
                let installed = base.release;
                if (head !== null) {
                    let local;
                    try {
                        local = head === remote.envelope ? remote : await parse(head);
                    }
                    catch { /* A torn or unsigned local head cannot establish a release floor. */ }
                    if (local)
                        installed = newer(local, installed);
                }
                const selected = newer(installed, remote);
                const probe = selected.probe;
                if (compareProgramVersions(programVersion, probe.minProgramVersion) < 0) {
                    return { status: 'force-program-update', minProgramVersion: probe.minProgramVersion };
                }
                // newer() already checks every signed field for equal sequences.
                const fromBundle = probe.sequence === base.release.probe.sequence;
                let manifest = fromBundle ? base.manifest : await cachedManifest(probe);
                let toPersist = fromBundle && head !== selected.envelope ? bundledBytes : undefined;
                if (!manifest) {
                    toPersist = new Uint8Array(await host.readManifest(probe.manifestSha256, probe.manifestSize, signal));
                    manifest = await verifyManifest(toPersist, probe, crypto, allowScripts, allowBytecode);
                }
                await scheduler.prepare(requiredAssets(manifest), true, { signal, onProgress: flight.report });
                signal.throwIfAborted();
                if (toPersist)
                    await host.writeCachedManifest(key, probe.manifestSha256, toPersist);
                signal.throwIfAborted();
                const unchanged = head === selected.envelope;
                if (unchanged ? await host.readHead(key) === head : await host.swapHead(key, head, selected.envelope)) {
                    signal.throwIfAborted();
                    const session = createSession(manifest, scheduler, access, release);
                    const result = Object.freeze({ status: 'ready', session });
                    pinned = result;
                    handedOff = true;
                    return result;
                }
                head = await host.readHead(key);
            }
        }
        finally {
            if (!handedOff)
                await release();
        }
    }
    async function start(options = {}) {
        options.signal?.throwIfAborted();
        if (pinned)
            return pinned;
        if (starting?.controller.signal.aborted)
            return afterDrain(starting.done, options.signal, () => start(options));
        if (starting)
            return starting.subscribe(options);
        const flight = new SharedOperation();
        starting = flight;
        const result = flight.subscribe(options);
        void flight.run(() => boot(flight), () => { starting = undefined; });
        return result;
    }
    async function compact() {
        const empty = { deletedBytes: 0, deletedFiles: 0 };
        if (!maintenance)
            return { status: 'unsupported', ...empty };
        let lease;
        try {
            lease = await maintenance.acquire(key, 'exclusive');
        }
        catch (error) {
            if (error instanceof Error && ['NotSupportedError', 'SecurityError'].includes(error.name)) {
                return { status: 'unsupported', ...empty };
            }
            throw error;
        }
        if (lease === null)
            return { status: 'busy', ...empty };
        try {
            const base = await openBundle();
            let manifest = base.manifest;
            const head = await host.readHead(key);
            if (head !== null) {
                const selected = newer(await parse(head), base.release);
                if (selected.probe.sequence !== base.release.probe.sequence) {
                    const catalog = await cachedManifest(selected.probe);
                    if (!catalog)
                        throw new Error('Missing or invalid current manifest during compaction');
                    manifest = catalog;
                }
            }
            const roots = manifest.assets.filter(a => {
                const group = manifest.groups[a.group];
                return group.policy === 'required' || !group.evictable;
            });
            const keep = new Set(assetClosure(manifest, roots.map(a => a.id)).map(a => a.sha256));
            return { status: 'compacted', ...await maintenance.sweep(key, keep) };
        }
        finally {
            await lease();
        }
    }
    return Object.freeze({ start, compact });
}
