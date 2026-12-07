import type { CompactionResult } from '../../types.js';
import type { DownloadOptions, HotfixOptions, StartResult } from './contract.js';
export type * from './contract.js';
export type { CompactionResult, Crypto, Scope } from '../../types.js';
export interface HotfixClient {
    start(options?: DownloadOptions): Promise<StartResult>;
    compact(): Promise<CompactionResult>;
}
export declare function createHotfixClient(options: HotfixOptions): HotfixClient;
