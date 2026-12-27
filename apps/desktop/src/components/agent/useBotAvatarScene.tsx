import { useReducedMotion } from 'motion/react'
import { useEffect, useId, useRef, useState } from 'react'

import type React from 'react'

// Each light's first delay, the length of one blink, and how many: a round lasts 6 s.
const LIGHTS = [
  [0, 1700, 3],
  [500, 2200, 2],
  [800, 1600, 3],
] as const
const ROUND_MS = 6000
const BLINK: Keyframe[] = [
  { offset: 0, opacity: 0, easing: 'ease-in-out' },
  { offset: 0.38, opacity: 1 },
  { offset: 0.57, opacity: 1, easing: 'ease-in-out' },
  { offset: 1, opacity: 0 },
]

const markups = new Map<string, Promise<string>>()

function sceneMarkup(url: string): Promise<string> {
  let markup = markups.get(url)

  if (!markup) {
    markup = fetch(url)
      .then((response) => (response.ok ? response.text() : ''))
      .catch(() => '')
    markups.set(url, markup)
  }

  return markup
}

/**
 * A scene background drawn inline over its still image, so its lights (`g.shine`) can blink:
 * pointing at the character plays one round, at most once per round, never under Reduce
 * motion or for a touch. Changing the scene or the character, or unmounting, puts them out.
 */
export function useBotAvatarScene(
  url: string | undefined,
  character: string,
): { scene: React.ReactNode; onPointerEnter: (event: React.PointerEvent) => void } {
  const reduceMotion = useReducedMotion() ?? false
  const [loaded, setLoaded] = useState<{ url: string; markup: string }>()
  const root = useRef<HTMLSpanElement>(null)
  const playing = useRef<Animation[]>([])
  const nextStart = useRef(0)
  // Several scenes on one screen each clip to their own disc.
  const prefix = `scene${useId().replace(/[^\w-]/g, '')}`
  const markup = url && loaded?.url === url ? loaded.markup : ''

  useEffect(() => {
    if (!url) return
    let live = true

    void sceneMarkup(url).then((text) => {
      if (live) setLoaded({ url, markup: text })
    })

    return () => {
      live = false
    }
  }, [url])

  useEffect(
    () => () => {
      playing.current.forEach((animation) => animation.cancel())
      playing.current = []
      nextStart.current = 0
    },
    [markup, character, reduceMotion],
  )

  function onPointerEnter(event: React.PointerEvent) {
    const lights = root.current?.querySelectorAll('g.shine') ?? []
    const now = performance.now()

    if (reduceMotion || event.pointerType === 'touch' || now < nextStart.current) return
    if (lights.length !== LIGHTS.length) return
    nextStart.current = now + ROUND_MS
    playing.current = Array.from(lights, (light, index) => {
      const [delay, duration, iterations] = LIGHTS[index]

      return light.animate(BLINK, { delay, duration, iterations, fill: 'none' })
    })
  }

  const scene = markup ? (
    <span
      ref={root}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 [&>svg]:size-full"
      // Our own bundled file; its ids are made unique to this face.
      dangerouslySetInnerHTML={{
        __html: markup.replace(/(id="|url\(#)([\w-]+)/g, `$1${prefix}-$2`),
      }}
    />
  ) : null

  return { scene, onPointerEnter }
}
