import type { CacheCounts } from '../../types.js';
import type { AssetV2 } from './contract.js';
type Key = [scope: string, hash: string];
export interface Stage {
    id: string;
    size: number;
    length: number;
    count: number;
    etag: string | null;
    prefixHash: string;
    busy: boolean;
    resumable: boolean;
}
export declare class InvalidBytes extends Error {
}
export declare class WriterSuperseded extends Error {
}
export declare function openHotfixStore(name: string): {
    readHead(scope: string): Promise<string | null>;
    swapHead(scope: string, expected: string | null, next: string): Promise<boolean>;
    readCachedManifest(scope: string, hash: string): Promise<Uint8Array<ArrayBufferLike> | null>;
    writeCachedManifest(scope: string, hash: string, bytes: Uint8Array): Promise<void>;
    hasObject(scope: string, asset: AssetV2): Promise<boolean>;
    readObject(scope: string, asset: AssetV2): Promise<Uint8Array<ArrayBuffer>>;
    invalidateObject(scope: string, asset: AssetV2): Promise<void>;
    begin(key: Key, size: number, coordinated: boolean): Promise<Stage>;
    scan: (key: Key, stage: Stage, accept: (bytes: Uint8Array, offset: number) => void) => Promise<void>;
    save(key: Key, stage: Stage, bytes?: Uint8Array): Promise<void>;
    finish(key: Key, stage: Stage): Promise<void>;
    abandon(key: Key, stage: Stage, discard: boolean): Promise<void>;
    sweep(scope: string, retained: ReadonlySet<string>): Promise<CacheCounts>;
};
export type HotfixStore = ReturnType<typeof openHotfixStore>;
export {};
