import { Paperclip } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { t } from '../../i18n'

import { GAP, LANE } from './bot-pin-order'
import { TypingPreview } from './bot-status-line'

import type { Item } from './types'

// The tail tip dips a little into the face, so the bubble sits mostly above it.
const OVERLAP = 12

/**
 * The newest message, or the typing dots, floats above the face, iMessage style. It may cover a free
 * neighbour in its row, up to two columns wide; the tail stays on its own face
 * and the body slides to stay inside its span.
 *
 * The shelf clips (it animates its height) and the sidebar list masks its edges, so the bubble is
 * portaled to the body and anchored to the face: it may rise above the shelf and the list. It hides
 * once its place leaves the list at either end, so it does not scroll over the header or footer; a
 * two-line message is taller than its lane and still rises a few pixels above the list.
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
  const anchor = `--pin-bubble-${useId().replace(/[^\w-]/g, '')}`

  useLayoutEffect(() => {
    const width = body.current?.offsetWidth ?? 0

    setX(Math.min(Math.max(center - width / 2, 0), span.width - width))
  }, [center, span.width, bot.preview, bot.typing])

  return (
    <>
      {/* The bubble's place in the list, as two hairlines: the top of its lane and its tail tip.
          The bubble shows only while the list shows both. */}
      {[
        { name: `${anchor}-top`, top: 0 },
        { name: anchor, top: LANE + OVERLAP - 1 },
      ].map(({ name, top }) => (
        <span
          key={name}
          aria-hidden
          className="pointer-events-none absolute h-px"
          style={{ left: -span.before, width: span.width, top, anchorName: name }}
        />
      ))}
      {createPortal(
        <span
          className="pointer-events-none fixed z-40"
          style={{
            positionAnchor: `${anchor}-top`,
            left: 'anchor(left)',
            top: 'anchor(top)',
            positionVisibility: 'anchors-visible',
          }}
        >
          <span
            data-pin-bubble={bot.key}
            className="pointer-events-none fixed flex flex-col items-start"
            style={{
              positionAnchor: anchor,
              left: 'anchor(left)',
              bottom: 'anchor(bottom)',
              width: span.width,
              positionVisibility: 'anchors-visible',
            }}
          >
            <span
              ref={body}
              style={{ left: x, maxWidth: Math.min(span.width, max) }}
              className="relative flex min-w-0 items-start gap-1 rounded-[10px] border border-line-control bg-surface-raised px-1.5 py-[3px] text-left text-[11px] leading-[14px] text-main shadow-lg"
            >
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
                filter:
                  'drop-shadow(0 4px 2px rgb(0 0 0 / 0.1)) drop-shadow(0 2px 1px rgb(0 0 0 / 0.1))',
              }}
              aria-hidden
            >
              <path d="M0 0 L6 6 L12 0 Z" fill="currentColor" />
              <path d="M0 0.5 L6 6 L12 0.5" fill="none" className="stroke-line-control" />
            </svg>
          </span>
        </span>,
        document.body,
      )}
    </>
  )
}
