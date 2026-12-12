import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  clickZoomScale,
  imageFitScale,
  imageZoomScale,
  keptZoom,
  thumbnailFlight,
  wheelZoomFactor,
  zoomPresets,
  zoomScrollOffset,
} from './imageZoom.ts'

test('a tall screenshot fits on open and can grow to readable actual size', () => {
  const fit = imageFitScale(1440, 12000, 1200, 800)

  assert.equal(fit, 800 / 12000)
  assert.equal(imageZoomScale(1, fit), 1)
  assert.equal(imageZoomScale(0.001, fit), fit)
  assert.equal(imageZoomScale(100, fit), 8)
})

test('a zoom down to the fitted size is kept as Fit, which follows the window', () => {
  const fit = 0.4

  assert.equal(keptZoom(null, fit), null)
  assert.equal(keptZoom(fit / 1.5, fit), null, 'zoom out at Fit')
  assert.equal(keptZoom(fit, fit), null)
  assert.equal(keptZoom(fit + 0.000001, fit), null)
  assert.equal(keptZoom(0.6, fit), 0.6)
  assert.equal(keptZoom(20, fit), 8)
  assert.equal(keptZoom(1, 1), null, 'actual size of an image that fits is Fit')
})

test('a click zooms a fitted image to actual size, or to twice its size when it already fits', () => {
  assert.equal(clickZoomScale(800 / 12000), 1)
  assert.equal(clickZoomScale(0.74), 1.48)
  assert.equal(clickZoomScale(1), 2)
  assert.equal(clickZoomScale(5), 8)
})

test('Ctrl/⌘ + wheel zooms by exp(−Δ × 0.01), one event counting for 40px at most', () => {
  assert.equal(wheelZoomFactor(0), 1)
  assert.ok(Math.abs(wheelZoomFactor(-10) - Math.exp(0.1)) < 1e-12)
  assert.equal(wheelZoomFactor(400), Math.exp(-0.4))
  assert.equal(wheelZoomFactor(-400), Math.exp(0.4))
})

test('zoom preserves the point under the cursor across centered and scrollable images', () => {
  assert.equal(zoomScrollOffset(100, 1000, 500, 0, 250), 250)
  assert.equal(zoomScrollOffset(1000, 2000, 500, 400, 100), 900)
  assert.equal(zoomScrollOffset(2000, 100, 500, 900, 100), 0)
  assert.equal(zoomScrollOffset(100, 1000, 500, 0, 0), 0)
  assert.equal(zoomScrollOffset(2000, 1000, 500, 1500, 250), 500)
})

test('the % menu offers only steps the fitted image can grow to', () => {
  assert.deepEqual(zoomPresets(800 / 12000), [0.25, 0.5, 1, 2, 4, 8])
  assert.deepEqual(zoomPresets(0.6), [1, 2, 4, 8])
  assert.deepEqual(zoomPresets(1), [1, 2, 4, 8])
})

test('the image grows out of its thumbnail cropped the way the thumbnail showed it', () => {
  const thumb = { left: 100, top: 500, width: 48, height: 48 }
  const flight = thumbnailFlight(thumb, { left: 300, top: 100, width: 400, height: 200 })

  assert.ok(flight)
  assert.equal(flight.x, -376)
  assert.equal(flight.y, 324)
  assert.equal(flight.scale, 0.24)
  assert.ok(Math.abs(flight.clipX - 100) < 1e-9)
  assert.equal(flight.clipY, 0)
  // What stays visible after the crop and scale is exactly the thumbnail.
  assert.ok(Math.abs((400 - 2 * flight.clipX) * flight.scale - 48) < 1e-9)
  assert.equal(thumbnailFlight({ ...thumb, width: 0 }, thumb), null)
})
