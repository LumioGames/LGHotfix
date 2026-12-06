import type { Store, Transport } from '../types.js'
export type { Store, Transport } from '../types.js'
export interface MiniNetwork {
  request(options: {
    url: string
    method?: 'GET'
    dataType?: 'text'
    responseType?: 'text' | 'arraybuffer'
    success(response: {statusCode: number; data: unknown}): void
    fail(error: unknown): void
  }): unknown
}
export interface MiniStorage {
  readonly env: {readonly USER_DATA_PATH: string}
  getStorageSync(key: string): unknown
  /** 用于区分键缺失与已保存的 null 或 undefined。 */
  getStorageInfoSync?(): {readonly keys: readonly string[]}
  setStorageSync(key: string, value: string): void
  removeStorageSync?(key: string): void
  getFileSystemManager(): object
}
export function createMiniTransport(api: MiniNetwork, baseUrl: string): Transport
export function createMiniStore(api: MiniStorage, options?: {
  /** 只在所有读写都发生在同一个主 JS 运行时的宿主上开启维护。 */
  readonly singleRuntime?: boolean
}): Store
