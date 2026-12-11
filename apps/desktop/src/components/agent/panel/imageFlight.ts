import { thumbnailFlight } from './imageZoom'

/** The viewer image's `rounded-lg` corner. */
const CORNER = 8

/** A critically damped spring, sampled: it settles without overshoot. */
export const SPRING = 'linear(0, 0.143, 0.383, 0.592, 0.743, 0.844, 0.907, 0.946, 0.969, 0.982, 1)'

/**
 * The grow out of the thumbnail, the shrink back into it, and a zoom between Fit
 * and a fixed size. The viewer's own fade-out lasts as long as the shrink, so Base
 * UI unmounts it only once the image has landed.
 */
export const FLIGHT_MS = { in: 300, out: 220, zoom: 250 }
/** Without a thumbnail to grow from, the image fades in once loaded. */
const FADE = { duration: 200, easing: 'cubic-bezier(0, 0, 0.2, 1)' }

/** The on-screen thumbnail of `url` outside the viewer, preferring the one the viewer opened from. */
export function findThumbnail(url: string, viewer: Element | null, opener: Element | null) {
  const visible = [...document.querySelectorAll('img')].filter((img) => {
    if (img.getAttribute('src') !== url || viewer?.contains(img)) return false
    const box = img.getBoundingClientRect()

    return (
      box.width > 0 &&
      box.height > 0 &&
      box.bottom > 0 &&
      box.right > 0 &&
      box.top < window.innerHeight &&
      box.left < window.innerWidth
    )
  })

  return visible.find((img) => opener?.contains(img)) ?? visible.at(0) ?? null
}

export function reducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Grow the fitted image out of its thumbnail on open, or shrink it back on close.
 * Without a thumbnail it fades in, and leaves with the viewer's own fade.
 */
export function flyImage(
  img: HTMLImageElement,
  viewport: HTMLElement | null,
  thumb: Element | null,
  direction: 'in' | 'out',
): Animation | null {
  if (typeof img.animate !== 'function' || reducedMotion()) return null
  const flight = thumb
    ? thumbnailFlight(thumb.getBoundingClientRect(), img.getBoundingClientRect())
    : null

  if (!flight) {
    return direction === 'in'
      ? img.animate([{ opacity: 0 }, { opacity: 1 }], { ...FADE, fill: 'backwards' })
      : null
  }
  const still = { transform: 'none', clipPath: `inset(0px round ${String(CORNER)}px)` }
  const away = {
    transform: `translate(${String(flight.x)}px, ${String(flight.y)}px) scale(${String(flight.scale)})`,
    clipPath: `inset(${String(flight.clipY)}px ${String(flight.clipX)}px round ${String(CORNER / flight.scale)}px)`,
  }
  // The scroll viewport would clip the image while it is outside it.
  const overflow = viewport?.style.overflow ?? ''

  if (viewport) viewport.style.overflow = 'visible'
  const animation = img.animate(direction === 'in' ? [away, still] : [still, away], {
    duration: FLIGHT_MS[direction],
    easing: SPRING,
    fill: direction === 'out' ? 'forwards' : 'backwards',
  })
  const restore = () => {
    if (viewport) viewport.style.overflow = overflow
  }

  animation.addEventListener('cancel', restore)
  if (direction === 'in') animation.addEventListener('finish', restore)

  return animation
}

/** Ease the image from where it was drawn before a zoom (`before`) to where it is drawn now. */
export function settleZoom(img: HTMLImageElement, before: DOMRect) {
  if (typeof img.animate !== 'function' || reducedMotion()) return
  const after = img.getBoundingClientRect()

  if (after.width <= 0 || before.width <= 0) return
  const x = before.left - after.left
  const y = before.top - after.top

  img.animate(
    [
      {
        transformOrigin: '0 0',
        transform: `translate(${String(x)}px, ${String(y)}px) scale(${String(before.width / after.width)})`,
      },
      { transformOrigin: '0 0', transform: 'none' },
    ],
    { duration: FLIGHT_MS.zoom, easing: SPRING },
  )
}
