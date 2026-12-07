import type { Crypto, Scope } from '../types.js';
export * from '../types/protocol.js';
export function checkScope(value: unknown): asserts value is Scope;
export function checkId(value: unknown, allowProgram?: boolean): asserts value is string;
export function validDataExtension(type: string, ext: string): boolean;
export function verifySignedPayload(text: string, crypto: Crypto): Promise<unknown>;
