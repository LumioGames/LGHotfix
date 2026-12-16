import type { Crypto } from '../types.js'
import type { BusinessHost } from '../src/hotfix/business-contract.js'
import type { HotfixOptions } from '../src/hotfix/contract.js'

export interface DesktopHotfixOptions {
  /** 宿主主进程拥有的可写私有目录。 */
  readonly root: string
  readonly baseUrl: string
  readonly crypto: Crypto
  readonly fetch?: typeof fetch
}
export function createDesktopHotfixHost(options: DesktopHotfixOptions): BusinessHost
export function readDesktopBundle(directory: string): Promise<HotfixOptions['bundled']>
