export function acquireWebLock(locks: LockManager, key: string, mode: LockMode): Promise<(() => Promise<void>) | null>;
export function storedHead(value: unknown): string;
