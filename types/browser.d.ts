import type { Fetch, Store, Transport } from '../types.js'
export type { Fetch, Store, Transport } from '../types.js'
export function createHttpTransport(baseUrl: string, fetchImpl?: Fetch): Transport
export function createBrowserStore(databaseName?: string): Store
