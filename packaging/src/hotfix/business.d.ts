import type { BusinessOptions, BusinessResult } from './business-contract.js';
export type * from './business-contract.js';
export { mergeConfig } from './config.js';
/** Identifies genuine transport or host offline-mode failures; never swallows HTTP errors, integrity errors, storage faults or aborts. */
export declare function isHotfixTransportError(error: unknown): boolean;
export declare function startBusiness(options: BusinessOptions): Promise<BusinessResult>;
