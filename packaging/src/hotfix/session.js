import { assetClosure } from './protocol.js';
import { uniqueObjects } from './scheduler.js';
/** Stop accepting new work synchronously, then wait for each existing consumer. */
class Lifetime {
    operations = new Set();
    closing;
    track(task) {
        this.operations.add(task);
        const finished = () => { this.operations.delete(task); };
        task.then(finished, finished);
        return task;
    }
    use(run) {
        if (this.closing)
            return Promise.reject(new Error('Resource already closed'));
        return this.track(Promise.resolve().then(run));
    }
    close(release) {
        if (!this.closing)
            this.closing = (async () => {
                // An in-progress resolve can still hand off a retained handle.
                while (this.operations.size)
                    await Promise.allSettled([...this.operations]);
                await release();
            })();
        return this.closing;
    }
}
function resolvedAsset(asset, uri, access, parent) {
    const lifetime = new Lifetime();
    let released;
    parent.track(new Promise(resolve => { released = resolve; }));
    let blob;
    let url;
    const bytes = () => access.read(asset);
    return Object.freeze({
        asset, ...(uri === undefined ? {} : { uri }),
        readBytes: () => lifetime.use(bytes),
        ...(asset.kind === 'data' && typeof Blob !== 'undefined' && typeof globalThis.URL?.createObjectURL === 'function' ? {
            toBlobUrl: () => lifetime.use(() => {
                if (!blob)
                    blob = bytes().then(data => {
                        url = URL.createObjectURL(new Blob([new Uint8Array(data)], { type: asset.type }));
                        return url;
                    }).catch(error => { blob = undefined; throw error; });
                return blob;
            }),
        } : {}),
        release: () => lifetime.close(async () => {
            try {
                if (url)
                    URL.revokeObjectURL(url);
            }
            finally {
                released();
            }
        }),
    });
}
export function createSession(manifest, scheduler, access, release) {
    const lifetime = new Lifetime();
    const byId = new Map(manifest.assets.map(a => [a.id, a]));
    const groupIds = new Map(Object.keys(manifest.groups).map(g => [g, []]));
    for (const a of manifest.assets)
        groupIds.get(a.group).push(a.id);
    const group = (name) => {
        const roots = groupIds.get(name);
        if (!roots)
            throw new Error('Unknown group ' + name);
        return roots;
    };
    const preloadGroups = Object.keys(manifest.groups).filter(name => manifest.groups[name].policy === 'preload')
        .sort((a, b) => manifest.groups[a].order - manifest.groups[b].order);
    return Object.freeze({
        manifest,
        prefetch: (targets, options) => lifetime.use(() => {
            const groups = targets === undefined ? preloadGroups : targets.groups ?? [];
            const ids = [...groups.flatMap(group), ...(targets?.ids ?? [])];
            return scheduler.prepare(assetClosure(manifest, ids), false, options);
        }),
        ensureGroup: (name, options) => lifetime.use(() => scheduler.prepare(assetClosure(manifest, group(name)), true, options)),
        resolve: (id, options) => lifetime.use(async () => {
            const asset = byId.get(id);
            if (!asset)
                throw new Error('Unknown asset ' + id);
            await scheduler.prepare(assetClosure(manifest, [id]), true, options);
            const uri = asset.kind === 'script' ? undefined : await access.uri(asset);
            options?.signal?.throwIfAborted();
            return resolvedAsset(asset, uri, access, lifetime);
        }),
        getGroupStatus: (name) => lifetime.use(async () => {
            let ready = true, loadedBytes = 0, totalBytes = 0;
            for (const a of uniqueObjects(assetClosure(manifest, group(name)))) {
                totalBytes += a.size;
                if (await access.has(a))
                    loadedBytes += a.size;
                else {
                    ready = false;
                    loadedBytes += scheduler.loaded(a.sha256);
                }
            }
            return { ready, loadedBytes, totalBytes };
        }),
        close: () => lifetime.close(release),
    });
}
