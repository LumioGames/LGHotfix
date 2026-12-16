import { createController } from './cancellation.js';
import { mergeConfig } from './config.js';
import { decodeUtf8 } from './utf8.js';
import { createBusinessVM } from './vm.js';
export class ResourceFailure extends Error {
    constructor(cause) {
        super(cause instanceof Error ? cause.message : 'Business resource unavailable');
        this.cause = cause;
    }
}
export class ImageIntegrityFailure extends Error {
}
export class BootTimeout extends Error {
    constructor() { super('Business first frame timeout'); }
}
async function read(session, id, signal) {
    try {
        const handle = await session.resolve(id, { signal });
        try {
            return await handle.readBytes();
        }
        finally {
            await handle.release();
        }
    }
    catch (cause) {
        throw new ResourceFailure(cause);
    }
}
async function load(options, session) {
    const { manifest } = session;
    const entry = manifest.assets.find(a => a.kind === 'bytecode');
    if (!entry)
        throw new Error('Missing business bytecode entry');
    const assets = new Map(manifest.assets.map(asset => [asset.id, asset]));
    const patches = Object.create(null);
    for (const id of Object.keys(options.defaults)) {
        const asset = assets.get(id);
        if (!asset || asset.kind !== 'data' || asset.type !== 'application/json' ||
            manifest.groups[asset.group].policy !== 'required') {
            throw new Error('Missing required JSON config ' + id);
        }
        patches[id] = JSON.parse(decodeUtf8(await read(session, id, options.signal)));
    }
    const configs = mergeConfig(options.defaults, patches);
    const bytes = await read(session, entry.id, options.signal);
    return { configs, bytes };
}
/** While boot owns the session, a timed-out callback cannot keep the old cache lease alive. */
function guard(session, signal) {
    let handles = new Set();
    async function request(options = {}, run) {
        if (!handles)
            return run(options);
        signal.throwIfAborted();
        const outer = options.signal;
        if (!outer || outer === signal)
            return run({ ...options, signal });
        outer.throwIfAborted();
        const both = createController();
        const stop = () => both.abort(signal.aborted ? signal.reason : outer.reason);
        signal.addEventListener('abort', stop);
        outer.addEventListener('abort', stop);
        try {
            return await run({ ...options, signal: both.signal });
        }
        finally {
            signal.removeEventListener('abort', stop);
            outer.removeEventListener('abort', stop);
        }
    }
    const guarded = {
        ...session,
        prefetch: (targets, options) => request(options, o => session.prefetch(targets, o)),
        ensureGroup: (group, options) => request(options, o => session.ensureGroup(group, o)),
        async resolve(id, options) {
            const handle = await request(options, o => session.resolve(id, o));
            if (signal.aborted) {
                await handle.release();
                signal.throwIfAborted();
            }
            handles?.add(handle);
            return handle;
        },
    };
    return {
        session: Object.freeze(guarded),
        confirm() { handles = undefined; },
        async revoke() { await Promise.all(Array.from(handles, handle => handle.release())); },
    };
}
export async function firstFrame(options, session, confirm) {
    const { configs, bytes } = await load(options, session);
    const controller = createController();
    const { signal } = controller;
    const resources = guard(session, signal);
    const { signal: external, timeoutMs = 15_000 } = options;
    external?.throwIfAborted();
    let stop;
    const cancelled = new Promise((_, reject) => { stop = reject; });
    const cancel = () => stop(external?.reason);
    external?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(() => stop(new BootTimeout()), timeoutMs);
    const deadline = Date.now() + timeoutMs;
    function check() {
        signal.throwIfAborted();
        external?.throwIfAborted();
        if (Date.now() >= deadline)
            throw new BootTimeout();
    }
    async function run() {
        await options.validateConfig?.(configs);
        check();
        const vm = createBusinessVM(bytes, configs, options.limits);
        let rendered = false;
        const context = Object.freeze({
            configs, session: resources.session,
            vm: Object.freeze({
                frame(input) {
                    signal.throwIfAborted();
                    const frame = vm.frame(input);
                    rendered = true;
                    return frame;
                },
            }),
        });
        check();
        await options.boot(context, signal);
        check();
        if (!rendered)
            throw new Error('Business boot completed without a successful VM frame');
        return context;
    }
    try {
        let context;
        try {
            context = await Promise.race([cancelled, run()]);
        }
        finally {
            clearTimeout(timer);
            external?.removeEventListener('abort', cancel);
        }
        await confirm();
        resources.confirm();
        return context;
    }
    catch (error) {
        controller.abort(error);
        await resources.revoke();
        throw error;
    }
}
