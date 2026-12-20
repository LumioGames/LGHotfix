import type { Awaitable, Crypto, Scope } from '../../types.js';
import type { DownloadOptions, HotfixHost, HotfixOptions, HotfixSession, HotfixSignal } from './contract.js';
export type ConfigMap = Readonly<Record<string, unknown>>;
export interface VMLimits {
    readonly maxSteps?: number;
    readonly maxCommands?: number;
}
export interface BusinessFrame {
    readonly result: number;
    readonly commands: Float64Array;
}
export interface BusinessVM {
    frame(input: Readonly<Record<string, number>>): BusinessFrame;
}
export interface BusinessHost extends HotfixHost {
    acquireBoot(scopeKey: string): Promise<() => Awaitable<void>>;
}
export interface BusinessImage {
    /** Only the installed, signed bundle can omit remote-only objects during offline recovery. */
    readonly restoreInstalled?: boolean;
    readonly signal?: HotfixSignal;
    readonly session: HotfixSession;
    readonly envelope: string;
    readonly manifestBytes: Uint8Array;
    readonly manifestSha256: string;
    readonly crypto: Crypto;
}
export interface BusinessMount {
    current(scope: Scope): Promise<string | null>;
    activate(image: BusinessImage): Promise<void>;
}
export interface BusinessContext {
    readonly session: HotfixSession;
    readonly configs: ConfigMap;
    readonly vm: BusinessVM;
}
export interface BusinessOptions extends HotfixOptions, DownloadOptions {
    readonly host: BusinessHost;
    readonly defaults: ConfigMap;
    readonly validateConfig?: (configs: ConfigMap) => void;
    readonly limits?: VMLimits;
    readonly mount?: BusinessMount;
    readonly timeoutMs?: number;
    readonly offline?: boolean;
    /** When true, transport/offline failures (including WeChat offline mode) fall back to the verified local/installed release. */
    readonly offlineFallback?: boolean;
    readonly boot: (context: BusinessContext, signal: HotfixSignal) => Awaitable<void>;
}
export type BusinessResult = ({
    readonly status: 'ready';
    readonly recovery?: string;
    readonly offline?: boolean;
} & BusinessContext) | {
    readonly status: 'reloading';
    readonly manifestSha256: string;
    readonly recovery?: string;
} | {
    readonly status: 'force-program-update';
    readonly minProgramVersion: string;
};
