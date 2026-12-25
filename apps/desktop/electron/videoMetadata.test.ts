import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { readVideo } from './videoMetadata.ts'

function box(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8)

  head.writeUInt32BE(body.length + 8, 0)
  head.write(type, 4, 'latin1')

  return Buffer.concat([head, body])
}

// Version 0 `mvhd`: timescale at byte 12, length at byte 16.
function movie(scale: number, length: number): Buffer {
  const mvhd = Buffer.alloc(100)

  mvhd.writeUInt32BE(scale, 12)
  mvhd.writeUInt32BE(length, 16)

  return Buffer.concat([box('ftyp', Buffer.from('isom')), box('moov', box('mvhd', mvhd))])
}

test('the duration is read without a thumbnailer, as on Linux', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'video-'))
  const path = join(dir, 'clip.mp4')

  try {
    await writeFile(path, movie(1000, 7500))
    assert.deepEqual(await readVideo(path), { duration: 7.5 })
    assert.deepEqual(await readVideo(path, () => Promise.reject(new Error('no codec'))), {
      duration: 7.5,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
