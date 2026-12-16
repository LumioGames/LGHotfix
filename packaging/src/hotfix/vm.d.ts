import type { BusinessVM, ConfigMap, VMLimits } from './business-contract.js';
export type { BusinessVM, BusinessFrame, ConfigMap, VMLimits } from './business-contract.js';
/** Configs are bound once. Omitting them permits a publisher to verify a binary
 * without a game's installed defaults, but such a VM cannot read missing configs. */
export declare function createBusinessVM(bytes: Uint8Array, configs?: ConfigMap, limits?: VMLimits): BusinessVM;
