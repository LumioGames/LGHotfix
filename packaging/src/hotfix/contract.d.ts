import type { Asset, Awaitable, CacheMaintenance, Crypto, Scope } from '../../types.js';
interface ReleaseIdentity extends Scope {
    readonly format: 2;
    readonly sequence: number;
    readonly release: string;
}
export interface ProbeV2 extends ReleaseIdentity {
    readonly minProgramVersion: string;
    readonly manifestSize: number;
    readonly manifestSha256: string;
}
export interface GroupV2 {
    readonly policy: 'required' | 'preload' | 'on-demand';
    readonly order: number;
    readonly bundled: boolean;
    readonly evictable: boolean;
}
export interface AssetV2 extends Asset {
    readonly group: string;
    readonly deps: readonly string[];
    readonly kind: 'data' | 'script' | 'bytecode';
    readonly ext: string;
}
export interface ManifestV2 extends ReleaseIdentity {
    readonly groups: Readonly<Record<string, GroupV2>>;
    readonly assets: readonly AssetV2[];
}
export interface DownloadProgress {
    readonly loadedBytes: number;
    readonly totalBytes: number;
}
export type HotfixSignal = typeof globalThis extends {
    AbortSignal: {
        prototype: infer S;
    };
} ? S : {
    readonly aborted: boolean;
    readonly reason: unknown;
    throwIfAborted(): void;
    addEventListener(type: 'abort', listener: () => void, options?: {
        once?: boolean;
    }): void;
    removeEventListener(type: 'abort', listener: () => void): void;
};
export interface DownloadOptions {
    readonly signal?: HotfixSignal;
    readonly onProgress?: (progress: DownloadProgress) => void;
}
export interface ObjectDownloadOptions {
    readonly signal?: HotfixSignal;
    /** Cumulative bytes for this object, including any verified resume prefix. */
    readonly onProgress?: (loadedBytes: number) => void;
}
export interface HotfixHost {
    readVersion(scope: Scope, signal?: HotfixSignal): Promise<string>;
    readManifest(hash: string, size: number, signal?: HotfixSignal): Promise<Uint8Array>;
    readHead(scopeKey: string): Promise<string | null>;
    swapHead(scopeKey: string, expected: string | null, next: string): Promise<boolean>;
    readCachedManifest(scopeKey: string, hash: string): Promise<Uint8Array | null>;
    writeCachedManifest(scopeKey: string, hash: string, bytes: Uint8Array): Promise<void>;
    hasObject(scopeKey: string, asset: AssetV2): Promise<boolean>;
    /** Verify the stored length and SHA-256 in the host. Missing or damaged data returns false. I/O failures reject. */
    verifyObject?(scopeKey: string, asset: AssetV2): Promise<boolean>;
    obtainObject(scopeKey: string, asset: AssetV2, options: ObjectDownloadOptions): Promise<void>;
    readObject(scopeKey: string, asset: AssetV2): Promise<Uint8Array>;
    invalidateObject(scopeKey: string, asset: AssetV2): Promise<void>;
    objectUri?(scopeKey: string, asset: AssetV2): Awaitable<string>;
    readonly maintenance?: CacheMaintenance;
}
export interface HotfixOptions {
    readonly scope: Scope;
    readonly programVersion: string;
    readonly bundled: {
        readonly envelope: string;
        readonly manifestBytes: Uint8Array;
        /** Verify the installed length and SHA-256 in the host. A mismatch returns false. */
        verify?(asset: AssetV2): Awaitable<boolean>;
        read(asset: AssetV2): Awaitable<Uint8Array>;
        uri?(asset: AssetV2): Awaitable<string | undefined>;
    };
    readonly host: HotfixHost;
    readonly crypto: Crypto;
    readonly approvedAssets?: boolean;
    readonly allowScripts?: boolean;
    readonly allowBytecode?: boolean;
}
export interface ResolvedAsset {
    readonly asset: AssetV2;
    readonly uri?: string;
    readBytes(): Promise<Uint8Array>;
    /** The URL remains valid until the caller releases this handle. */
    toBlobUrl?(): Promise<string>;
    release(): Promise<void>;
}
export interface PrefetchTargets {
    readonly groups?: readonly string[];
    readonly ids?: readonly string[];
}
export interface GroupStatus extends DownloadProgress {
    readonly ready: boolean;
}
export interface HotfixSession {
    readonly manifest: ManifestV2;
    prefetch(targets?: PrefetchTargets, options?: DownloadOptions): Promise<void>;
    ensureGroup(group: string, options?: DownloadOptions): Promise<void>;
    resolve(id: string, options?: DownloadOptions): Promise<ResolvedAsset>;
    getGroupStatus(group: string): Promise<GroupStatus>;
    close(): Promise<void>;
}
export type StartResult = {
    readonly status: 'ready';
    readonly session: HotfixSession;
} | {
    readonly status: 'force-program-update';
    readonly minProgramVersion: string;
};
export {};
