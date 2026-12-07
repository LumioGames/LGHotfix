import { createGameUpdates, type AssetUpdates, type CompactionResult } from '@lumiogames/update-kit'

export function compactCustomFactory(source: Pick<AssetUpdates, 'open' | 'stage'>): Promise<CompactionResult> {
  const { assets } = createGameUpdates({ target: 'web', assets: () => source })
  if (assets.status !== 'enabled') throw new Error(assets.reason)
  return assets.updates.compact()
}
