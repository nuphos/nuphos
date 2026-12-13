/**
 * React Flow 13 reads a unitless `fitView` padding as pixels. React Flow 12
 * read it as a fraction of the viewport, split across both sides. Express a
 * v12 fraction as the matching v13 percentage so views keep their framing.
 */
export function fitPadding(fraction: number): `${number}%` {
  return `${String((50 * fraction) / (1 + fraction))}%`
}

/** `fitView` padding React Flow 12 used when none was given. */
export const DEFAULT_FIT_PADDING = fitPadding(0.1)

/**
 * React Flow 12 defaults that 13 changed: a press on the pane starts panning
 * right away (any movement cancels the pane click), and selecting a node or
 * edge does not lift its edges above the others.
 */
export const REACT_FLOW_12_DEFAULTS = {
  elevateEdgesOnSelect: false,
  paneDragThreshold: 0,
} as const
