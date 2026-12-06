export type Awaitable<T> = T | Promise<T>

/** app、target 和 channel 使用小写 ASCII 路径标识。 */
export interface Scope {
  readonly app: string
  readonly target: string
  readonly channel: string
  readonly abi: number
}

export interface Asset {
  readonly id: string
  readonly type: string
  readonly size: number
  readonly sha256: string
}

export interface Manifest extends Scope {
  readonly format: 1
  readonly sequence: number
  readonly release: string
  readonly assets: readonly Asset[]
}

export interface Envelope {
  readonly keyId: string
  readonly payload: string
  readonly signature: string
}

export type PublicKeys = Readonly<Record<string, string>>

export interface Crypto {
  digest(bytes: Uint8Array): Awaitable<string>
  verify(keyId: string, bytes: Uint8Array, signatureHex: string): Awaitable<boolean>
}

export interface CacheCounts {
  readonly deletedFiles: number
  readonly deletedBytes: number
}

export interface CacheMaintenance {
  /** 共享请求等待独占操作完成。独占请求立即返回释放函数或 null（忙）。 */
  acquire(scopeKey: string, mode: 'shared' | 'exclusive'): Promise<(() => Awaitable<void>) | null>
  /** 调用方持有该 scope 的独占锁，只能清理本插件的资源对象。 */
  sweep(scopeKey: string, retainedHashes: ReadonlySet<string>): Promise<CacheCounts>
}

export interface CompactionResult extends CacheCounts {
  readonly status: 'compacted' | 'busy' | 'unsupported'
}

export interface Store {
  readonly maintenance?: CacheMaintenance
  readHead(scopeKey: string): Promise<string | null>
  swapHead(scopeKey: string, expected: string | null, next: string): Promise<boolean>
  readBlob(scopeKey: string, hash: string): Promise<Uint8Array | null>
  writeBlob(scopeKey: string, hash: string, bytes: Uint8Array): Promise<void>
}

export interface Transport {
  readCurrent(scope: Scope): Promise<string>
  readObject(scope: Scope, hash: string): Promise<Uint8Array>
}

export interface AssetOptions {
  readonly scope: Scope
  readonly bundled: Manifest
  readBundled(id: string): Awaitable<Uint8Array>
  readonly store: Store
  readonly transport: Transport
  readonly crypto: Crypto
  validateAsset?(entry: Asset, bytes: Uint8Array): Awaitable<void>
}

export interface AssetSession {
  readonly manifest: Manifest
  readonly source: 'bundled' | 'cache'
  readonly warning?: string
  read(id: string): Promise<Uint8Array>
  /** 等待已发起的读取完成，释放本局占用的资源版本。重复调用安全。 */
  close(): Promise<void>
}

export interface StageResult {
  readonly status: 'ready' | 'current' | 'superseded'
  readonly sequence: number
  readonly downloadedBytes: number
  readonly downloadedFiles: number
}

export interface AssetUpdateSource {
  open(): Promise<AssetSession>
  stage(): Promise<StageResult>
  compact?(): Promise<CompactionResult>
}

export interface AssetUpdates extends AssetUpdateSource {
  /** 安全回收本 scope 的旧资源。若有会话或下载正在使用缓存，立即返回 busy。 */
  compact(): Promise<CompactionResult>
}

export interface PlatformPolicy {
  readonly assets: 'cdn' | 'opt-in' | 'platform'
  readonly program: 'web' | 'manager' | 'platform' | 'unknown'
}

export interface PlatformUpdateManager {
  onCheckForUpdate(callback: (result: {hasUpdate: boolean}) => void): void
  onUpdateReady(callback: () => void): void
  onUpdateFailed(callback: () => void): void
  applyUpdate(): void
}

export interface ProgramOptions {
  readonly target: string
  readonly manager?: PlatformUpdateManager
  readonly currentBuild?: string
  readWebBuild?(): Awaitable<string>
  reload?(): Awaitable<void>
}

export interface ProgramState {
  readonly status: 'idle' | 'available' | 'ready' | 'current' | 'managed' | 'unsupported' | 'failed'
  readonly reason?: string
}

export interface ProgramUpdates {
  state(): ProgramState
  check(): Promise<ProgramState>
  activate(): Promise<ProgramState>
}

/** 可注入浏览器的原生 fetch。接口仅用到 HTTP 响应的这部分。 */
export interface FetchResponse {
  readonly ok: boolean
  readonly status: number
  text(): Promise<string>
  json(): Promise<unknown>
  arrayBuffer(): Promise<ArrayBuffer>
}
export type Fetch = (url: string, options?: {
  method?: 'GET'
  cache?: 'no-cache' | 'no-store' | 'default' | 'force-cache'
  redirect?: 'error' | 'follow'
  credentials?: 'omit' | 'same-origin'
}) => Promise<FetchResponse>

export function scopePath(scope: Scope): string
export function currentPath(scope: Scope): string
export function objectPath(hash: string): string
export function validateManifest(value: unknown, expectedScope?: Scope): Manifest
export function verifyEnvelope(text: string, scope: Scope, crypto: Crypto): Promise<Manifest>
/** subtle 可传入宿主原生的 SubtleCrypto 对象。 */
export function createWebCrypto(keys: PublicKeys, subtle?: object): Crypto
export function createAssets(options: AssetOptions): AssetUpdates
export function platformPolicy(target: string): PlatformPolicy
export function createProgramUpdates(options: ProgramOptions): ProgramUpdates
/** 构建入口的 HTTP 内容为 {build: string}，reader 返回其中的构建号。 */
export function createWebBuildReader(url?: string, fetchImpl?: Fetch): () => Promise<string>

/** 随新引擎/宿主一起交付，在游戏的构建配置中安装。 */
export interface GameUpdateAdapter {
  readonly assetDelivery: PlatformPolicy['assets']
  createProgram(): ProgramUpdates
}

export interface GameUpdateOptions {
  readonly target: string
  readonly program?: Omit<ProgramOptions, 'target'>
  /** 只有当前宿主允许时，入口才会构造资源更新器。 */
  readonly assets?: () => AssetUpdateSource
  readonly approvedAssets?: boolean
  readonly adapter?: GameUpdateAdapter
}

export type GameAssetChannel =
  | { readonly status: 'enabled'; readonly updates: AssetUpdates }
  | { readonly status: 'managed' | 'approval-required' | 'unconfigured' | 'unsupported'; readonly reason: string }

export interface GameUpdates {
  readonly program: ProgramUpdates
  readonly assets: GameAssetChannel
}

export function createGameUpdates(options: GameUpdateOptions): GameUpdates
