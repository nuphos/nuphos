// Reading a video file for the composer's tile, apart from Electron so it can be tested.
import { promises as fs } from 'node:fs'

export type VideoAttachment = { url?: string; duration?: number }

type Thumbnail = { isEmpty(): boolean; toDataURL(): string }

/** Seconds from the `mvhd` box of an MP4 or QuickTime file. */
async function movieDuration(path: string): Promise<number | undefined> {
  const file = await fs.open(path, 'r')

  try {
    let offset = 0
    let end = (await file.stat()).size
    const head = Buffer.alloc(32)

    while (offset + 8 <= end) {
      await file.read(head, 0, 16, offset)
      let size = head.readUInt32BE(0)
      const type = head.toString('latin1', 4, 8)
      let header = 8

      if (size === 1) {
        size = Number(head.readBigUInt64BE(8))
        header = 16
      }
      if (size === 0) size = end - offset
      if (size < header) return undefined
      if (type === 'moov') {
        end = offset + size
        offset += header
        continue
      }
      if (type === 'mvhd') {
        await file.read(head, 0, 32, offset + header)
        const long = head[0] === 1
        const scale = head.readUInt32BE(long ? 20 : 12)
        const length = long ? Number(head.readBigUInt64BE(24)) : head.readUInt32BE(16)

        return scale ? length / scale : undefined
      }
      offset += size
    }

    return undefined
  } finally {
    await file.close()
  }
}

/** `thumbnail` is absent where Electron has no OS thumbnailer (Linux). */
export async function readVideo(
  path: string,
  thumbnail?: (path: string) => Promise<Thumbnail>,
): Promise<VideoAttachment> {
  const [image, duration] = await Promise.all([
    thumbnail?.(path).catch(() => null),
    movieDuration(path).catch(() => {}),
  ])

  return {
    ...(image && !image.isEmpty() ? { url: image.toDataURL() } : {}),
    ...(duration === undefined ? {} : { duration }),
  }
}
