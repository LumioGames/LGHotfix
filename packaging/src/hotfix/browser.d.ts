import type { HotfixHost } from './contract.js';
export interface WebHotfixOptions {
    readonly baseUrl: string;
    readonly databaseName?: string;
    readonly fetch?: typeof fetch;
}
export declare function createWebHotfixHost({ baseUrl, databaseName, fetch: fetchImpl }: WebHotfixOptions): HotfixHost;
