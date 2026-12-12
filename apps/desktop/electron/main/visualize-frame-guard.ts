// An inline visualization (src/components/agent/visualize) runs script a model
// wrote in a sandboxed srcdoc frame, under a CSP that keeps it off the network.
// The sandbox does not stop a frame navigating itself, by script, a link or a
// meta refresh, and that request would carry whatever the page put in the URL;
// the next document would also load without the CSP. So a visualization frame,
// and every frame inside it, stays on its own document.
//
// The frame is known by its name when it is created, before any of its script
// has run. The page can rename itself, so from then on the frame's tree node
// id, which a navigation never changes, is what identifies it.

import type { WebContents } from 'electron'

export const VISUALIZE_FRAME_NAME = 'nuphos-visualize'

const OWN_DOCUMENT = new Set(['about:srcdoc', 'about:blank'])

export type GuardedFrame = { name: string; frameTreeNodeId: number; parent: GuardedFrame | null }

/** The visualization frames of one window, and which of their navigations to refuse. */
export class VisualizeFrames {
  private readonly held = new Set<number>()

  /** Holds `frame` from now on if it is a visualization. */
  created(frame: GuardedFrame): void {
    if (frame.name === VISUALIZE_FRAME_NAME) this.held.add(frame.frameTreeNodeId)
  }

  /** Whether `frame`, never a window's main frame, must not navigate to `url`. */
  blocks(frame: GuardedFrame, url: string): boolean {
    this.created(frame)
    if (OWN_DOCUMENT.has(url)) return false
    for (let at: GuardedFrame | null = frame; at; at = at.parent) {
      if (this.held.has(at.frameTreeNodeId)) return true
    }

    return false
  }
}

/** Holds every visualization frame in `contents`, and the frames inside them, to their own documents. */
export function guardVisualizeFrames(contents: WebContents): void {
  const frames = new VisualizeFrames()

  contents.on('frame-created', (_event, { frame }) => {
    if (frame) frames.created(frame)
  })
  contents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame || !event.frame) return
    if (frames.blocks(event.frame, event.url)) event.preventDefault()
  })
}
