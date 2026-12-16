import type { BusinessOptions, BusinessResult } from './business-contract.js';
export type * from './business-contract.js';
export { mergeConfig } from './config.js';
export declare function startBusiness(options: BusinessOptions): Promise<BusinessResult>;
