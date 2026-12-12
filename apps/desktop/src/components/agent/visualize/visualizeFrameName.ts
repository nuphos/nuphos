/**
 * An inline visualization frame's name. The main process holds a frame by this
 * name, and every frame inside it, to its own document
 * (electron/main/visualize-frame-guard.ts), whose test checks the two agree.
 * Kept apart so that test needs nothing from the DOM.
 */
export const VISUALIZE_FRAME_NAME = 'nuphos-visualize'
