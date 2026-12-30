// Gives up on the correction if the scroll never reports its end.
const SETTLE_TIMEOUT_MS = 1000

/**
 * Scrolls a transcript smoothly by `distance`, measured again on arrival: deferred messages
 * (DEFERRED_MESSAGE_STYLE) swap their placeholder height for the real one once they paint,
 * which shifts whatever the scroll was going to.
 */
export function glideTo(scroller: HTMLElement, distance: () => number) {
  const align = () =>
    scroller.scrollTo({ top: scroller.scrollTop + distance(), behavior: 'instant' })
  const start = distance()

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || Math.abs(start) < 1) {
    align()
    // What painted there shifts the target; settle on the next frame.
    requestAnimationFrame(align)

    return
  }
  // Land on the target once the scroll stops, unless the reader took over: any wheel, touch,
  // key or click (Jump to latest, the scrollbar, another tick) drops the correction.
  const intents = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const
  const done = (event: Event) => {
    window.clearTimeout(timer)
    scroller.removeEventListener('scrollend', done)
    for (const intent of intents) window.removeEventListener(intent, done, true)
    if (event.type === 'scrollend') align()
  }
  const timer = window.setTimeout(() => done(new Event('scrollend')), SETTLE_TIMEOUT_MS)

  scroller.addEventListener('scrollend', done)
  for (const intent of intents) {
    window.addEventListener(intent, done, { capture: true, passive: true })
  }
  scroller.scrollTo({ top: scroller.scrollTop + start, behavior: 'smooth' })
}
