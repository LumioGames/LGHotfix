import type { HotfixHost, HotfixOptions } from './contract.js';
import type { BusinessHost } from './business-contract.js';
export interface WebHotfixOptions {
    readonly baseUrl: string;
    readonly databaseName?: string;
    readonly fetch?: typeof fetch;
}
export declare function createWebHotfixHost(options: WebHotfixOptions): HotfixHost;
export interface WebBusinessOptions extends WebHotfixOptions {
    /** Only for a shell that guarantees no other JS context can start this scope. */
    readonly singleRuntime?: boolean;
}
/** A business journal must never overwrite an ordinary signed resource head. */
export declare function createWebBusinessHost(options: WebBusinessOptions): BusinessHost;
/** Read the immutable client-bundle that belongs to this installed shell. */
export declare function readWebBundle(directory?: string, fetchImpl?: typeof fetch): Promise<HotfixOptions['bundled']>;
