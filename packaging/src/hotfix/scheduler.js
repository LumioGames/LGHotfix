import { createController } from './cancellation.js';
/** One producer can have several independent callers, including callers joining mid-transfer. */
export class SharedOperation {
    controller = createController();
    done;
    finish;
    listeners = new Set();
    progress;
    ended = false;
    constructor() { this.done = new Promise(resolve => { this.finish = resolve; }); }
    subscribe(options) {
        const { signal, onProgress } = options;
        return new Promise((resolve, reject) => {
            signal?.throwIfAborted();
            const remove = () => {
                signal?.removeEventListener('abort', abort);
                this.listeners.delete(listener);
            };
            const leave = (error) => {
                remove();
                if (!this.listeners.size)
                    this.controller.abort(error);
                reject(error);
            };
            const abort = () => leave(signal?.reason);
            const listener = {
                report(value) {
                    try {
                        onProgress?.(value);
                    }
                    catch (error) {
                        leave(error);
                    }
                },
                settle(result) {
                    remove();
                    try {
                        resolve(result());
                    }
                    catch (error) {
                        reject(error);
                    }
                },
            };
            this.listeners.add(listener);
            signal?.addEventListener('abort', abort, { once: true });
            if (this.progress !== undefined)
                listener.report(this.progress);
        });
    }
    report = (value) => {
        if (this.ended || this.controller.signal.aborted)
            return;
        this.progress = value;
        for (const listener of this.listeners)
            listener.report(value);
    };
    async run(produce, cleanup) {
        let result;
        try {
            this.controller.signal.throwIfAborted();
            const value = await produce();
            result = () => value;
        }
        catch (error) {
            result = () => { throw error; };
        }
        this.ended = true;
        cleanup();
        this.finish();
        for (const listener of this.listeners)
            listener.settle(result);
    }
}
export async function afterDrain(done, signal, next) {
    if (!signal) {
        await done;
        return next();
    }
    signal.throwIfAborted();
    let abort;
    try {
        await Promise.race([done, new Promise((_, reject) => {
                abort = () => reject(signal.reason);
                signal.addEventListener('abort', abort, { once: true });
            })]);
    }
    finally {
        signal.removeEventListener('abort', abort);
    }
    signal.throwIfAborted();
    return next();
}
export function uniqueObjects(assets) {
    const hashes = new Set();
    return assets.filter(asset => {
        if (hashes.has(asset.sha256))
            return false;
        hashes.add(asset.sha256);
        return true;
    });
}
export class ObjectScheduler {
    obtain;
    jobs = new Map();
    urgent = new Set();
    background = new Set();
    running = 0;
    constructor(obtain) {
        this.obtain = obtain;
    }
    loaded(hash) { return this.jobs.get(hash)?.loaded ?? 0; }
    async drain() {
        await Promise.all([...this.jobs.values()].map(job => job.work.done));
    }
    pump() {
        while (this.running < 2) {
            // Reserve the second slot for foreground demand.
            const queue = this.urgent.size ? this.urgent : this.running === 0 ? this.background : undefined;
            const job = queue?.values().next().value;
            if (!queue || !job)
                return;
            queue.delete(job);
            job.running = true;
            this.running++;
            const { asset, work } = job;
            void work.run(async () => {
                await this.obtain(asset, { signal: work.controller.signal, onProgress: bytes => {
                        if (this.jobs.get(asset.sha256) !== job || work.controller.signal.aborted)
                            return;
                        if (!Number.isFinite(bytes))
                            return;
                        job.loaded = Math.max(job.loaded, Math.min(bytes, asset.size));
                        work.report(job.loaded);
                    } });
                work.controller.signal.throwIfAborted();
                job.loaded = asset.size;
                work.report(job.loaded);
            }, () => {
                this.jobs.delete(asset.sha256);
                this.running--;
                if (typeof queueMicrotask === 'function')
                    queueMicrotask(() => this.pump());
                else
                    void Promise.resolve().then(() => this.pump());
            });
        }
    }
    async request(asset, urgent, options) {
        options.signal?.throwIfAborted();
        let job = this.jobs.get(asset.sha256);
        if (job?.work.controller.signal.aborted) {
            return afterDrain(job.work.done, options.signal, () => this.request(asset, urgent, options));
        }
        if (!job) {
            job = { asset, work: new SharedOperation(), running: false, loaded: 0 };
            // Claim the hash before any async cache lookup or host call.
            this.jobs.set(asset.sha256, job);
            (urgent ? this.urgent : this.background).add(job);
            const queued = job;
            job.work.controller.signal.addEventListener('abort', () => {
                if (queued.running)
                    return;
                this.urgent.delete(queued);
                this.background.delete(queued);
                void queued.work.run(async () => { }, () => { this.jobs.delete(asset.sha256); });
            }, { once: true });
        }
        else if (urgent && this.background.delete(job)) {
            this.urgent.add(job);
        }
        const observed = job.work.subscribe(options);
        this.pump();
        return observed;
    }
    async prepare(assets, urgent, options = {}) {
        const objects = uniqueObjects(assets);
        const totalBytes = objects.reduce((sum, a) => sum + a.size, 0);
        let loadedBytes = 0;
        const cancel = createController();
        const abort = () => cancel.abort(options.signal?.reason);
        options.signal?.throwIfAborted();
        options.signal?.addEventListener('abort', abort, { once: true });
        try {
            options.onProgress?.({ loadedBytes, totalBytes });
            const waits = objects.map(asset => {
                let previous = 0;
                return this.request(asset, urgent, { signal: cancel.signal, onProgress: bytes => {
                        loadedBytes += bytes - previous;
                        previous = bytes;
                        options.onProgress?.({ loadedBytes, totalBytes });
                    } });
            });
            await Promise.all(waits);
            cancel.signal.throwIfAborted();
        }
        finally {
            options.signal?.removeEventListener('abort', abort);
            cancel.abort();
        }
    }
}
