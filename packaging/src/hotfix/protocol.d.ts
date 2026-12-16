import type { Scope, Crypto } from '../../types.js';
import type { AssetV2, ManifestV2, ProbeV2 } from './contract.js';
export declare const MAX_PROBE_BYTES: number;
export declare const MAX_MANIFEST_BYTES: number;
export declare const MAX_BYTECODE_BYTES: number;
export declare const BYTECODE_TARGETS: readonly string[];
export declare function versionPath(scope: Scope): string;
export declare function manifestPath(hash: string): string;
export declare function bundledObjectPath(asset: AssetV2): string;
export declare function compareProgramVersions(a: string, b: string): number;
export declare function verifyProbe(text: string, scope: Scope, crypto: Crypto): Promise<ProbeV2>;
export declare function validateManifestV2(value: unknown, scope?: Scope, allowScripts?: boolean, allowBytecode?: boolean): ManifestV2;
export declare function verifyManifest(bytes: Uint8Array, probe: ProbeV2, crypto: Crypto, allowScripts?: boolean, allowBytecode?: boolean): Promise<ManifestV2>;
/** Iterative post-order traversal works for long, valid asset chains as well as branching graphs. */
export declare function assetClosure(manifest: ManifestV2, ids: Iterable<string>): AssetV2[];
export declare function requiredAssets(manifest: ManifestV2): AssetV2[];
export declare function bundledAssets(manifest: ManifestV2): AssetV2[];
