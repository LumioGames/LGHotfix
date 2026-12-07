import type { AssetV2, DownloadOptions, ObjectDownloadOptions } from './contract.js';
type Watch<P> = {
    signal?: AbortSignal;
    onProgress?: (progress: P) => void;
};
/** One producer can have several independent callers, including callers joining mid-transfer. */
export declare class SharedOperation<T, P> {
    readonly controller: AbortController;
    readonly done: Promise<void>;
    private finish;
    private listeners;
    private progress?;
    private ended;
    constructor();
    subscribe(options: Watch<P>): Promise<T>;
    report: (value: P) => void;
    run(produce: () => Promise<T>, cleanup: () => void): Promise<void>;
}
export declare function afterDrain<T>(done: Promise<void>, signal: AbortSignal | undefined, next: () => Promise<T>): Promise<T>;
export declare function uniqueObjects(assets: readonly AssetV2[]): AssetV2[];
export declare class ObjectScheduler {
    private obtain;
    private jobs;
    private urgent;
    private background;
    private running;
    constructor(obtain: (asset: AssetV2, options: ObjectDownloadOptions) => Promise<void>);
    loaded(hash: string): number;
    drain(): Promise<void>;
    private pump;
    private request;
    prepare(assets: readonly AssetV2[], urgent: boolean, options?: DownloadOptions): Promise<void>;
}
export {};
