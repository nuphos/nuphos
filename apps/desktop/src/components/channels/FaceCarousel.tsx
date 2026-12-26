import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { t } from '../../i18n'
import { botAvatarBackgroundColor } from '../../lib/botAvatarBackgrounds'
import { botAvatarLabel } from '../../lib/botAvatars'
import { BotAvatarImage } from '../agent/BotAvatarImage'

import type { BotAvatarBackground } from '../../lib/botAvatarBackgrounds'
import type { BotAvatarFile } from '../../lib/botAvatars'
import type { KeyboardEvent, TransitionEvent } from 'react'

// One cell of the strip, in px, so the slide distance matches the layout exactly.
const STEP = 78
const SLIDE_MS = 380
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'

function mod(index: number, count: number): number {
  return ((index % count) + count) % count
}

/** How big a face reads from the centre. Transform only, so the slide never reflows. */
function faceScale(distance: number): number {
  if (distance <= 0) return 1
  if (distance === 1) return 0.52

  return 0.4
}

/**
 * Five faces on a strip. A step translates the strip by one cell and grows the face
 * moving into the centre; when that finishes, the strip jumps back with the new face
 * already centred, so the motion does not restart.
 */
export function FaceCarousel({
  file,
  background,
  faces,
  onPick,
}: {
  file: BotAvatarFile
  /** The names of the faces this team can pick, in the order shown. */
  faces: readonly string[]
  background: BotAvatarBackground
  onPick: (file: BotAvatarFile) => void
}) {
  const files = faces.map((name): BotAvatarFile => `${name}.svg`)
  const base = Math.max(files.indexOf(file), 0)
  const at = (index: number) => files[mod(index, files.length)] ?? file
  const [cursor, setCursor] = useState(base)
  const [delta, setDelta] = useState(0)
  const [snap, setSnap] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const deltaRef = useRef(0)
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  // Keep the timing on while idle, so the next translate eases instead of jumping.
  // The snap frame turns it off while the strip is re-centred on the new face.
  const glide = snap || reduce ? 'none' : `transform ${String(SLIDE_MS)}ms ${EASE}`

  useEffect(() => {
    deltaRef.current = delta
  }, [delta])

  useEffect(() => {
    // Follow a face chosen outside this strip. A step in progress keeps its own cursor.
    if (deltaRef.current === 0) setCursor(base)
  }, [base])

  useEffect(() => {
    if (!snap) return
    const frame = requestAnimationFrame(() => setSnap(false))

    return () => cancelAnimationFrame(frame)
  }, [snap])

  function go(step: number) {
    if (delta !== 0) return
    if (reduce) {
      const next = mod(cursor + step, files.length)
      const picked = at(next)

      setCursor(next)
      announce(picked)
      onPick(picked)

      return
    }
    setDelta(step)
    const picked = at(cursor + step)

    announce(picked)
    onPick(picked)
  }

  function landed(event: TransitionEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || event.propertyName !== 'transform' || delta === 0)
      return
    const next = mod(cursor + delta, files.length)

    setSnap(true)
    setCursor(next)
    setDelta(0)
  }

  const slots = [-2, -1, 0, 1, 2]
  const previousName = botAvatarLabel(at(cursor - 1))
  const nextName = botAvatarLabel(at(cursor + 1))

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    go(event.key === 'ArrowLeft' ? -1 : 1)
  }

  function announce(picked: BotAvatarFile) {
    setAnnouncement(botAvatarLabel(picked))
  }

  return (
    <div
      role="group"
      aria-roledescription={t('Carousel')}
      aria-label={t('Change avatar')}
      className="flex items-center gap-0.5"
      onKeyDown={onKeyDown}
    >
      <button
        type="button"
        aria-label={t('Previous: {name}', { name: previousName })}
        onClick={() => go(-1)}
        className="flex size-6 shrink-0 items-center justify-center rounded-md text-tertiary outline-none hover:bg-state-hover hover:text-main focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <ChevronLeft className="size-4" />
      </button>
      <div className="relative h-28 min-w-0 flex-1 overflow-hidden">
        <div
          onTransitionEnd={landed}
          className="absolute top-0 left-1/2 flex h-full items-center will-change-transform"
          style={{
            width: STEP * slots.length,
            transform: `translate3d(calc(-50% + ${String(-delta * STEP)}px), 0, 0)`,
            transition: glide,
          }}
        >
          {slots.map((place) => {
            const avatar = at(cursor + place)
            const distance = Math.abs(place - delta)
            const scale = faceScale(distance)

            return (
              <div
                key={place}
                className="flex shrink-0 items-center justify-center"
                style={{ width: STEP }}
              >
                <div
                  className="size-24 shrink-0"
                  style={{ transform: `scale(${String(scale)})`, transition: glide }}
                >
                  <button
                    type="button"
                    tabIndex={distance === 0 ? 0 : -1}
                    aria-label={botAvatarLabel(avatar)}
                    aria-current={distance === 0 ? 'true' : undefined}
                    onClick={() => {
                      // The centred face is a pick too: a photo Bot has not chosen it yet.
                      if (distance === 0) onPick(avatar)
                      else if (distance === 1) go(place > 0 ? 1 : -1)
                    }}
                    className="block size-full overflow-hidden p-0 outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
                    style={{
                      borderRadius: '50%',
                      background: botAvatarBackgroundColor(background),
                    }}
                  >
                    <BotAvatarImage file={avatar} still className="block size-full object-cover" />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      </div>
      <button
        type="button"
        aria-label={t('Next: {name}', { name: nextName })}
        onClick={() => go(1)}
        className="flex size-6 shrink-0 items-center justify-center rounded-md text-tertiary outline-none hover:bg-state-hover hover:text-main focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <ChevronRight className="size-4" />
      </button>
      <span className="sr-only" aria-live="polite">
        {announcement}
      </span>
    </div>
  )
}
