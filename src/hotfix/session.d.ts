import type { AssetV2, HotfixSession, ManifestV2 } from './contract.js';
import { ObjectScheduler } from './scheduler.js';
interface ObjectAccess {
    has(asset: AssetV2): Promise<boolean>;
    read(asset: AssetV2): Promise<Uint8Array>;
    uri(asset: AssetV2): Promise<string | undefined>;
}
export declare function createSession(manifest: ManifestV2, scheduler: ObjectScheduler, access: ObjectAccess, release: () => Promise<void>): HotfixSession;
export {};
