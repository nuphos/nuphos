// What a window's sandboxed frames may load: a file preview its own file, a
// visualization its own document.

import { guardFilePreviewFrames } from './file-preview-guard'
import { guardVisualizeFrames } from './visualize-frame-guard'

import type { WebContents } from 'electron'

export function guardFrames(contents: WebContents): void {
  guardFilePreviewFrames(contents)
  guardVisualizeFrames(contents)
}
