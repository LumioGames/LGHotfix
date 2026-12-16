#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { generateKeys, packRelease, rollBack } from '../src/publish/archive.js'
import { requiredAssets } from '../src/hotfix/protocol.js'
import { publishRelease } from '../src/publish/mirrors.js'

const usage = `game-update keygen --private FILE --public FILE --key-id ID
game-update pack --config FILE --out DIR
game-update publish --from DIR --keys FILE --mirror DIR [--mirror DIR ...]
game-update publish --from DIR --keys FILE --origins FILE [--mirror DIR ...]
game-update rollback --from DIR --sequence N --out DIR

format 2 单目标的 --from 指向 cdn-release/。以 targets 代替 target 可一次签发多个目标，
每个目标生成 client-bundle/ 和 cdn-release/。批量 publish 和 rollback 的 --from 指向含 targets.json 的输出根目录。
pack 和 rollback 从 UPDATE_KIT_SIGNING_KEY_FILE 读取私钥文件。`

const flags = {
  keygen: ['private', 'public', 'key-id'],
  pack: ['config', 'out'],
  publish: ['from', 'keys', 'mirror', 'origins'],
  rollback: ['from', 'sequence', 'out'],
}

async function main(args) {
  const [command, ...rest] = args
  if (command === '--help' || command === '-h') { console.log(usage); return }
  if (!Object.hasOwn(flags, command)) throw new Error(usage)
  const options = Object.fromEntries(flags[command].map(name => [name, { type: 'string', multiple: name === 'mirror' }]))
  const { values } = parseArgs({ args: rest, options })
  for (const name of flags[command]) {
    if (command === 'publish' && (name === 'origins' || name === 'mirror')) continue
    if (!values[name] || values[name].length === 0) throw new Error('缺少参数 --' + name)
  }
  let manifest
  switch (command) {
    case 'keygen':
      await generateKeys(values.private, values.public, values['key-id'])
      console.log('已生成签名密钥，公钥编号 ' + values['key-id'])
      return
    case 'pack':
      manifest = await packRelease(values.config, values.out)
      break
    case 'publish':
      manifest = await publishRelease(values.from, values.keys, values.mirror, values.origins)
      break
    case 'rollback':
      if (!/^\d+$/.test(values.sequence)) throw new Error('--sequence 必须是正整数')
      manifest = await rollBack(values.from, Number(values.sequence), values.out)
      break
  }
  const batch = Array.isArray(manifest)
  const list = batch ? manifest : [manifest]
  let summary = command + ' OK，序号 ' + list[0].sequence
  if (batch) summary += '，' + list.length + ' 个目标，每目标资源 ' + list[0].assets.length + ' 项'
  else summary += '，资源 ' + manifest.assets.length + ' 项'
  if (command === 'pack' && list[0].format === 2) {
    const required = new Map(list.flatMap(requiredAssets).map(asset => [asset.sha256, asset.size]))
    const size = [...required.values()].reduce((total, bytes) => total + bytes, 0)
    summary += (batch ? '，各目标启动必需合计去重 ' : '，启动必需 ') + required.size + ' 个对象、' + size + ' 字节'
  }
  console.log(summary)
}

try { await main(process.argv.slice(2)) } catch (error) {
  console.error('game-update ' + error.message)
  process.exitCode = 1
}
