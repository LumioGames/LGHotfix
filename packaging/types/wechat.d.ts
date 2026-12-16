import type { Crypto } from '../types.js'
import type { BusinessHost } from '../src/hotfix/business-contract.js'
import type { HotfixOptions } from '../src/hotfix/contract.js'
import type { MiniNetwork, MiniStorage } from './mini.js'

export interface WeChatHotfixOptions {
  /** 同一个游戏只允许一个主 JS 运行时读写热更缓存。 */
  readonly api: MiniNetwork & MiniStorage
  readonly baseUrl: string
  readonly crypto: Crypto
}
export function createWeChatHotfixHost(options: WeChatHotfixOptions): BusinessHost
export function readWeChatBundle(api: Pick<MiniStorage, 'getFileSystemManager'>, directory?: string):
  Promise<HotfixOptions['bundled']>
