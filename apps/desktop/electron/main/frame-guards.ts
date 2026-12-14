// What a window's sandboxed frames may load: a file preview its own file, an
// artifact or a visualization its own document.

import { guardFilePreviewFrames } from './file-preview-guard'
import { guardSrcdocFrames } from './srcdoc-frame-guard'

import type { WebContents } from 'electron'

export function guardFrames(contents: WebContents): void {
  guardFilePreviewFrames(contents)
  guardSrcdocFrames(contents)
}
