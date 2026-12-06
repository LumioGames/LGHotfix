import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

function png(rgb) {
  function chunk(type, bytes) {
    const tag = Buffer.from(type)
    const result = Buffer.alloc(12 + bytes.length)
    result.writeUInt32BE(bytes.length)
    tag.copy(result, 4)
    bytes.copy(result, 8)
    result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4)
    return result
  }
  // 1 × 1 的 8 位真彩色 PNG。首个扫描线字节为 PNG 的过滤器编号。
  const header = Buffer.alloc(13)
  header.writeUInt32BE(1, 0)
  header.writeUInt32BE(1, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from([0, ...rgb]))), chunk('IEND', Buffer.alloc(0))])
}

function wave(frequency) {
  // 8 kHz、单声道、16 位 PCM 提示音。
  const samples = 640
  const wav = Buffer.alloc(44 + samples * 2)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(16000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(samples * 2, 40)
  for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(6000 * Math.sin(2 * Math.PI * frequency * i / 8000)), 44 + i * 2)
  return wav
}

const json = value => Buffer.from(JSON.stringify(value), 'utf8')

export async function fixtureRelease(root, scope, sequence) {
  const first = sequence === 1
  const glyphs = { '米': ['10101', '01110', '11111', '01110', '10101'] }
  if (!first) glyphs['来'] = ['01110', '10101', '11111', '01110', '10101']
  const records = [
    ['image/customer', 'image/png', 'character.png', png(first ? [48, 78, 122] : [76, 148, 70])],
    ['audio/greeting', 'audio/wav', 'greeting.wav', wave(first ? 330 : 440)],
    ['text/dialogue', 'application/json', 'dialogue.json', json({ caption: first ? '米' : '来米' })],
    ['font/glyphs', 'application/json', 'glyphs.json', json(glyphs)],
    ['shared/palette', 'application/json', 'palette.json', json({ ink: '#232732' })],
  ]
  const dir = join(root, 'source-' + sequence)
  await mkdir(dir)
  for (const [, , name, bytes] of records) await writeFile(join(dir, name), bytes)
  const config = join(dir, 'release.json')
  await writeFile(config, JSON.stringify({
    ...scope, sequence, release: 'r' + sequence, keyId: 'qa',
    assets: records.map(([id, type, file]) => ({ id, type, file })),
  }))
  return { config, bytes: new Map(records.map(([id, , , bytes]) => [id, bytes])) }
}
