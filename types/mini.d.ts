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
  setStorageSync(key: string, value: string): void
  getFileSystemManager(): object
}
export function createMiniTransport(api: MiniNetwork, baseUrl: string): Transport
export function createMiniStore(api: MiniStorage): Store
