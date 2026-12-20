import { scopePath } from '../../src/protocol.js';
import { BootTimeout, firstFrame, ImageIntegrityFailure, ResourceFailure } from './business-boot.js';
import { openJournal, recoveryMessage } from './business-journal.js';
import { createHotfixClient } from './client.js';
import { mergeConfig } from './config.js';
import { BYTECODE_TARGETS, compareProgramVersions } from './protocol.js';
export { mergeConfig } from './config.js';
/** Identifies genuine transport or host offline-mode failures; never swallows HTTP errors, integrity errors, storage faults or aborts. */
export function isHotfixTransportError(error) {
    if (!(error instanceof Error) || error.name === 'AbortError')
        return false;
    const tagged = error;
    if (tagged.hotfixTransport === true || tagged.code === 'hotfix.offline' || tagged.code === 'hotfix.transport') {
        return true;
    }
    return /^(?:Failed to fetch(?: version\.json)?|fetch failed|NetworkError when attempting to fetch resource\.?|Load failed|网络中断)$/i.test(error.message)
        || /^(?:(?:微信|小游戏)资源请求失败 )?(?:(?:request|downloadFile):fail (?:url not in domain list|.*(?:network|connect|offline|timeout|dns|断网|无网络))|api (?:can'?t|cannot) use in offline mode)/i.test(error.message);
}
/** A client may exchange its private head. Only health confirmation can change the durable good release. */
async function prepare(options, good, pick, localOnly) {
    const { host, bundled } = options;
    let head = good.envelope;
    let catalog = bundled.manifestBytes;
    let running = false;
    let invalidated = false;
    const offline = () => options.offline || (!running && localOnly());
    function capture(bytes) {
        if (!options.mount)
            return bytes;
        catalog = new Uint8Array(bytes);
        return catalog;
    }
    const isolated = {
        readHead: async () => head,
        async swapHead(_, expected, next) {
            if (head !== expected)
                return false;
            head = next;
            return true;
        },
        readVersion: async (_, signal) => (await pick(signal)).envelope,
        async readCachedManifest(key, hash) {
            const bytes = await host.readCachedManifest(key, hash);
            return bytes ? capture(bytes) : null;
        },
        async readManifest(hash, size, signal) {
            if (offline())
                throw new ResourceFailure(new Error('Verified business manifest unavailable offline'));
            return capture(await host.readManifest(hash, size, signal));
        },
        writeCachedManifest: host.writeCachedManifest.bind(host),
        hasObject: host.hasObject.bind(host),
        verifyObject: host.verifyObject?.bind(host),
        readObject: host.readObject.bind(host),
        async invalidateObject(key, asset) {
            await host.invalidateObject(key, asset);
            invalidated = true;
        },
        objectUri: host.objectUri?.bind(host),
        async obtainObject(key, asset, request) {
            try {
                if (offline())
                    throw new Error('Business object unavailable offline: ' + asset.id);
                await host.obtainObject(key, asset, request);
            }
            catch (error) {
                if (running)
                    throw error;
                throw new ResourceFailure(error);
            }
        },
        maintenance: host.maintenance,
    };
    const client = createHotfixClient({ ...options, allowScripts: false, host: isolated });
    const result = await client.start({ signal: options.signal, onProgress: options.onProgress }).catch(error => {
        if (invalidated && offline())
            throw new ResourceFailure(error);
        throw error;
    });
    if (result.status !== 'ready')
        return result;
    return { ...result, catalog, envelope: head, confirm() { running = true; } };
}
async function startLocked(options, key) {
    const { mount, signal, host, scope, crypto, programVersion } = options;
    const record = await openJournal(options, key);
    const { installed, good, pending, damaged, verify, save } = record;
    for (const release of [installed, good, pending?.release]) {
        if (release && compareProgramVersions(programVersion, release.probe.minProgramVersion) < 0) {
            return { status: 'force-program-update', minProgramVersion: release.probe.minProgramVersion };
        }
    }
    let { blocked } = record;
    let selected = good;
    let local = options.offline === true;
    let recovery = damaged ? 'Damaged business boot record' : undefined;
    const active = await mount?.current(scope);
    function useInstalled(reason) {
        selected = installed;
        local = true;
        const prior = recovery ?? (blocked && recoveryMessage(blocked));
        recovery = prior ? prior + '. ' + reason : reason;
    }
    if (pending) {
        local = true;
        const { release, phase } = pending;
        if (release === installed) {
            if (active && active !== installed.probe.manifestSha256) {
                // Keep the requested rescue root until a genuine reload or cold start. Never request it in a loop.
                throw new Error('Recovery navigation interrupted. Restart from the installed application');
            }
            useInstalled('Restored installed business image');
        }
        else if (phase === 'mounting' && active === release.probe.manifestSha256) {
            selected = release;
        }
        else if (release !== good) {
            blocked = { release, reason: 'interrupted' };
            await save(good, blocked);
        }
        else
            useInstalled('Navigation to healthy business image interrupted');
    }
    function resumingTrial() {
        return pending?.phase === 'mounting' && selected === pending.release && selected !== good && selected !== installed;
    }
    async function quarantine(error) {
        blocked = { release: selected, reason: error instanceof ResourceFailure ? 'unavailable' :
                error instanceof BootTimeout ? 'timeout' : 'failed' };
        await save(good, blocked);
        const detail = error instanceof Error ? error.message : error;
        recovery = recoveryMessage(blocked) + (typeof detail === 'string' && detail ? ': ' + detail : '');
        selected = good;
        local = true;
    }
    async function pick(request) {
        if (!local) {
            const remote = await verify(await host.readVersion(scope, request));
            if (remote.probe.sequence > good.probe.sequence) {
                if (!blocked || remote.probe.sequence > blocked.release.probe.sequence ||
                    compareProgramVersions(programVersion, remote.probe.minProgramVersion) < 0)
                    selected = remote;
            }
        }
        if (selected === good && blocked) {
            local = true;
            recovery ??= recoveryMessage(blocked);
        }
        return selected;
    }
    for (;;) {
        signal?.throwIfAborted();
        let prepared;
        try {
            // The installation can serve as a rescue session without lowering the durable release floor.
            prepared = await prepare(options, selected === installed ? installed : good, pick, () => local);
        }
        catch (error) {
            signal?.throwIfAborted();
            if (resumingTrial() && error instanceof ResourceFailure) {
                await quarantine(error);
                continue;
            }
            if (local && selected === good && good !== installed && error instanceof ResourceFailure) {
                useInstalled('Verified local release unavailable. Restored installed business image');
                continue;
            }
            if (pending?.phase === 'mounting' && selected === pending.release)
                await save(good, blocked);
            throw error;
        }
        if (prepared.status !== 'ready')
            return prepared;
        const { session, catalog, envelope } = prepared;
        const { manifestSha256 } = selected.probe;
        const trial = selected !== good && selected !== installed;
        let handedOff = false;
        let confirming = false;
        try {
            signal?.throwIfAborted();
            const navigate = mount && active !== manifestSha256 && !(active === null && selected === installed);
            if (navigate || trial) {
                await save(good, blocked, { phase: navigate ? 'mounting' : 'running', release: selected });
            }
            else if (pending)
                await save(good, blocked);
            try {
                signal?.throwIfAborted();
                if (navigate) {
                    await mount.activate({ session, envelope, manifestSha256, manifestBytes: catalog, crypto, signal,
                        restoreInstalled: selected === installed });
                    return { status: 'reloading', manifestSha256, recovery };
                }
                const context = await firstFrame(options, session, async () => {
                    confirming = true;
                    await save(trial ? selected : good, trial ? undefined : blocked);
                });
                prepared.confirm();
                handedOff = true;
                return { status: 'ready', recovery, ...context };
            }
            catch (error) {
                if (confirming)
                    throw error;
                if (!trial || signal?.aborted || (error instanceof ResourceFailure && !resumingTrial())) {
                    await save(good, blocked);
                    signal?.throwIfAborted();
                    const damagedRoot = navigate && error instanceof ImageIntegrityFailure;
                    if ((local || damagedRoot) && selected === good && good !== installed) {
                        const reason = damagedRoot ? error.message : 'Local business recovery failed';
                        useInstalled(reason + '. Restored installed business image');
                        continue;
                    }
                    throw error;
                }
                await quarantine(error);
            }
        }
        finally {
            if (!handedOff)
                await session.close();
        }
    }
}
export async function startBusiness(options) {
    const { host, signal, bundled, timeoutMs = 15_000 } = options;
    signal?.throwIfAborted();
    const scope = Object.freeze({ ...options.scope });
    const key = scopePath(scope);
    if (options.allowBytecode !== true || !BYTECODE_TARGETS.includes(scope.target)) {
        throw new Error('Business bytecode is not authorized');
    }
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
        throw new Error('Invalid business timeoutMs');
    }
    if (typeof options.boot !== 'function')
        throw new TypeError('Missing business boot callback');
    const snapshot = {
        ...options, scope, timeoutMs, defaults: mergeConfig({}, options.defaults),
        bundled: { envelope: bundled.envelope, manifestBytes: new Uint8Array(bundled.manifestBytes),
            read: bundled.read.bind(bundled), verify: bundled.verify?.bind(bundled), uri: bundled.uri?.bind(bundled) },
    };
    const unlock = await host.acquireBoot(key);
    if (typeof unlock !== 'function')
        throw new Error('Missing exclusive business boot lock');
    let result;
    try {
        signal?.throwIfAborted();
        try {
            result = await startLocked(snapshot, key);
        }
        catch (error) {
            const cause = error instanceof ResourceFailure ? error.cause : error;
            if (!snapshot.offlineFallback || snapshot.offline === true || signal?.aborted || !isHotfixTransportError(cause)) {
                throw cause;
            }
            const fallback = await startLocked({ ...snapshot, offline: true }, key);
            if (fallback.status === 'ready') {
                const reason = 'offline: ' + (cause instanceof Error ? cause.message : String(cause));
                result = { ...fallback, offline: true, recovery: fallback.recovery ? `${fallback.recovery}. ${reason}` : reason };
            }
            else {
                result = fallback;
            }
        }
        return result;
    }
    catch (error) {
        if (error instanceof ResourceFailure)
            throw error.cause;
        throw error;
    }
    finally {
        try {
            await unlock();
        }
        catch (error) {
            if (result?.status === 'ready')
                await result.session.close();
            throw error;
        }
    }
}
