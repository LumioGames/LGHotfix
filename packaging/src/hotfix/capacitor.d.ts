import type { BusinessMount } from './business-contract.js';
import type { HotfixOptions } from './contract.js';
declare const privateDirectories: readonly ["DATA", "LIBRARY", "LIBRARY_NO_CLOUD"];
type PrivateDirectory = typeof privateDirectories[number];
type Location<D> = {
    directory: D;
    path: string;
};
type Kind = 'file' | 'directory';
interface NativeFilesystem<D> {
    readFile(options: Location<D>): Promise<{
        data: string | Blob;
    }>;
    writeFile(options: Location<D> & {
        data: string;
    }): Promise<unknown>;
    readdir(options: Location<D>): Promise<{
        files: readonly {
            name: string;
            type: Kind;
        }[];
    }>;
    mkdir(options: Location<D> & {
        recursive: boolean;
    }): Promise<unknown>;
    rmdir?(options: Location<D> & {
        recursive: boolean;
    }): Promise<unknown>;
    rename(options: {
        directory: D;
        toDirectory: D;
        from: string;
        to: string;
    }): Promise<unknown>;
    getUri(options: Location<D>): Promise<{
        uri: string;
    }>;
}
/** Native Capacitor plugins, injected by the installed application. Binary I/O omits encoding. */
export interface CapacitorMountOptions<D extends PrivateDirectory = PrivateDirectory> {
    readonly platform: 'ios' | 'android';
    readonly directory: D;
    readonly filesystem: NativeFilesystem<NoInfer<D>>;
    readonly webView: {
        getServerBasePath(): Promise<{
            path: string;
        }>;
        setServerBasePath(options: {
            path: string;
        }): Promise<unknown>;
    };
    /** Original application files, including index.html and the original client-bundle/ tree. */
    readonly shell: Readonly<Record<string, Uint8Array>>;
}
export interface CapacitorMount extends BusinessMount {
    readonly bundled: HotfixOptions['bundled'];
}
export declare function createCapacitorMount<D extends PrivateDirectory>({ platform, filesystem, webView, directory, shell }: CapacitorMountOptions<D>): CapacitorMount;
export {};
