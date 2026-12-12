export function imageFitScale(
  width: number,
  height: number,
  viewWidth: number,
  viewHeight: number,
) {
  if (width <= 0 || height <= 0 || viewWidth <= 0 || viewHeight <= 0) return 1

  return Math.min(1, viewWidth / width, viewHeight / height)
}

/** The most the viewer zooms. Fit never passes 100%, so 4× Fit never passes this. */
export const MAX_ZOOM = 8

/** How close to the fitted size still counts as it. */
export const FIT_SLACK = 0.00001

export function imageZoomScale(scale: number, fit: number) {
  return Math.max(fit, Math.min(MAX_ZOOM, scale))
}

/** The zoom to keep for `scale`: null, Fit, at or below the fitted size, so it follows the window. */
export function keptZoom(scale: number | null, fit: number) {
  if (scale === null) return null
  const kept = imageZoomScale(scale, fit)

  return kept > fit + FIT_SLACK ? kept : null
}

/** The viewer's % menu: fixed steps from the fitted size up to the 800% limit. */
export function zoomPresets(fit: number) {
  return [0.25, 0.5, 1, 2, 4, MAX_ZOOM].filter((preset) => preset >= fit - FIT_SLACK)
}

/** Where a click on the fitted image zooms to: actual size, and at least twice the fitted size. */
export function clickZoomScale(fit: number) {
  return Math.min(MAX_ZOOM, Math.max(1, fit * 2))
}

/** How far one Ctrl/⌘ + wheel or pinch event zooms; one event counts for 40px at most. */
export function wheelZoomFactor(deltaY: number) {
  return Math.exp(-Math.max(-40, Math.min(40, deltaY)) * 0.01)
}

type Box = { left: number; top: number; width: number; height: number }

/** How to draw the fitted image over its thumbnail: scaled to cover it, cropped like `object-cover`. */
export function thumbnailFlight(thumb: Box, image: Box) {
  if (image.width <= 0 || image.height <= 0 || thumb.width <= 0 || thumb.height <= 0) return null
  const scale = Math.max(thumb.width / image.width, thumb.height / image.height)

  return {
    x: thumb.left + thumb.width / 2 - (image.left + image.width / 2),
    y: thumb.top + thumb.height / 2 - (image.top + image.height / 2),
    scale,
    clipX: Math.max(0, (image.width - thumb.width / scale) / 2),
    clipY: Math.max(0, (image.height - thumb.height / scale) / 2),
  }
}

export function zoomScrollOffset(
  oldSize: number,
  newSize: number,
  viewport: number,
  scroll: number,
  pointer: number,
) {
  if (oldSize <= 0) return 0
  const point = (scroll + pointer - Math.max(0, (viewport - oldSize) / 2)) / oldSize
  const next = point * newSize + Math.max(0, (viewport - newSize) / 2) - pointer

  return Math.max(0, Math.min(Math.max(0, newSize - viewport), next))
}
