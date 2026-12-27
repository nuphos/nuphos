// The composer's video tile: a still frame from the OS thumbnailer and the
// running time from the file's `mvhd` box. Either may be missing (WebM has no
// box, Linux no thumbnailer); the tile then shows without it.
import { nativeImage } from 'electron'

import { readVideo } from './videoMetadata.ts'

import type { VideoAttachment } from './videoMetadata.ts'

export type { VideoAttachment }

export function readVideoAttachment(path: string): Promise<VideoAttachment> {
  // Absent on Linux, whatever Electron's types say.
  const thumbnail =
    typeof nativeImage.createThumbnailFromPath === 'function'
      ? (file: string) => nativeImage.createThumbnailFromPath(file, { width: 256, height: 256 })
      : undefined

  return readVideo(path, thumbnail)
}
