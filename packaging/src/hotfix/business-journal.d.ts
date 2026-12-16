import type { BusinessOptions } from './business-contract.js';
import type { ProbeV2 } from './contract.js';
export interface Release {
    envelope: string;
    probe: ProbeV2;
}
export interface Pending {
    phase: 'mounting' | 'running';
    release: Release;
}
export interface Block {
    release: Release;
    reason: 'interrupted' | 'failed' | 'timeout' | 'unavailable';
}
export declare function recoveryMessage(block: Block): string;
/** Called under acquireBoot. The journal can point at signed releases, never grant trust to one. */
export declare function openJournal({ host, scope, crypto, bundled }: BusinessOptions, key: string): Promise<{
    installed: Release;
    verify: (envelope: string) => Promise<Release>;
    good: Release;
    blocked: Block | undefined;
    pending: Pending | undefined;
    damaged: boolean;
    save: (healthy: Release, block?: Block, next?: Pending) => Promise<void>;
}>;
