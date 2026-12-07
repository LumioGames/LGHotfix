import { verifyProbe } from '../hotfix/protocol.js'
import { verifyEnvelope } from '../protocol.js'
import { parseJson } from './files.js'

// 本地源和对象存储都用签名内容判定能否前进。ETag 仅参与对象存储的比较交换。
export async function checkPublished(text, release, historical, name) {
  const verify = release.probe ? verifyProbe : verifyEnvelope
  const current = await verify(text, release.manifest, release.crypto)
  if (current.sequence > release.manifest.sequence) throw new Error('拒绝回退已发布序号 ' + name)
  if (historical || current.sequence === release.manifest.sequence) {
    const previous = parseJson(text, '已发布的版本')
    if (previous.payload !== release.envelope.payload || previous.keyId !== release.envelope.keyId ||
        previous.signature !== release.envelope.signature) {
      throw new Error('同一序号的已签名清单发生冲突 ' + name)
    }
  }
}
