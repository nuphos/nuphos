import { Paperclip } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'

import { t } from '../../i18n'
import { StatusDot } from '../ui/status-dot'

import { GAP, LANE } from './bot-pin-order'
import { TypingPreview } from './bot-status-line'

import type { Item } from './types'

// The tail tip lands this far into the face; LANE + OVERLAP fits a two-line bubble.
const OVERLAP = 23

/**
 * The newest message, or the typing dots, floats over the face, iMessage style. It may cover a free
 * neighbour in its row, up to two columns wide; the tail stays on its own face
 * and the body slides to stay inside its span.
 */
export function PinBubble({
  bot,
  span,
  cellWidth,
}: {
  bot: Item
  span: { before: number; width: number }
  cellWidth: number
}) {
  const center = cellWidth / 2 + span.before
  const max = 2 * cellWidth + GAP
  const body = useRef<HTMLSpanElement>(null)
  const [x, setX] = useState(0)

  useLayoutEffect(() => {
    const width = body.current?.offsetWidth ?? 0

    setX(Math.min(Math.max(center - width / 2, 0), span.width - width))
  }, [center, span.width, bot.preview, bot.typing])

  return (
    <span
      className="pointer-events-none absolute z-10 flex -translate-y-full flex-col items-start"
      style={{ left: -span.before, width: span.width, top: LANE + OVERLAP }}
    >
      <span
        ref={body}
        style={{ left: x, maxWidth: max }}
        className="relative flex min-w-0 items-start gap-1 rounded-[10px] border border-line-control bg-surface-raised px-1.5 py-[3px] text-left text-[11px] leading-[14px] text-main shadow-lg"
      >
        {bot.dot === 'waiting' && (
          <StatusDot tone="attention" label={t('Needs your input')} className="mt-1" />
        )}
        {/* Bare dots one text line tall, so the bubble keeps its size when the reply lands. */}
        {bot.typing && <TypingPreview className="h-[14px]" />}
        {!bot.typing &&
          (bot.preview === t('Attachment') ? (
            <span className="flex items-center gap-1 text-secondary">
              <Paperclip aria-label={t('Attachment')} className="my-px size-3" />
              {/* The word only fits once a neighbour lends its column. */}
              {span.width > cellWidth + GAP && (
                <span className="whitespace-nowrap">{bot.preview}</span>
              )}
            </span>
          ) : (
            <span className="line-clamp-2 min-w-0 break-words">{bot.preview}</span>
          ))}
      </span>
      <svg
        width="12"
        height="6"
        viewBox="0 0 12 6"
        className="relative -mt-px text-surface-raised"
        // A short shadow that matches the body's shadow-lg without bleeding up into it.
        style={{
          left: center - 6,
          filter: 'drop-shadow(0 4px 2px rgb(0 0 0 / 0.1)) drop-shadow(0 2px 1px rgb(0 0 0 / 0.1))',
        }}
        aria-hidden
      >
        <path d="M0 0 L6 6 L12 0 Z" fill="currentColor" />
        <path d="M0 0.5 L6 6 L12 0.5" fill="none" className="stroke-line-control" />
      </svg>
    </span>
  )
}
