import type { BusinessContext, BusinessOptions } from './business-contract.js';
import type { HotfixSession } from './contract.js';
export declare class ResourceFailure extends Error {
    constructor(cause: unknown);
}
export declare class ImageIntegrityFailure extends Error {
}
export declare class BootTimeout extends Error {
    constructor();
}
export declare function firstFrame(options: BusinessOptions, session: HotfixSession, confirm: () => Promise<void>): Promise<BusinessContext>;
