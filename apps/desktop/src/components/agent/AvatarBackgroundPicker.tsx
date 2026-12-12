import clsx from 'clsx'
import { useRef } from 'react'

import { t } from '../../i18n'
import {
  BOT_AVATAR_BACKGROUNDS,
  botAvatarBackgroundColor,
  botAvatarBackgroundLabel,
} from '../../lib/botAvatarBackgrounds'

import type { BotAvatarBackground } from '../../lib/botAvatarBackgrounds'
import type React from 'react'

/** The tint a Bot's character sits on, as one radio group in the character grid's tiles. */
export function AvatarBackgroundPicker({
  value,
  onChange,
  start = false,
  dots = false,
}: {
  value: BotAvatarBackground
  onChange: (background: BotAvatarBackground) => void
  /** Lines the tiles up with the fields above them; the caller labels the group. */
  start?: boolean
  /** Small color discs in one row, as in the face popover. */
  dots?: boolean
}) {
  const tiles = useRef<(HTMLButtonElement | null)[]>([])
  const current = Math.max(BOT_AVATAR_BACKGROUNDS.indexOf(value), 0)

  function move(event: React.KeyboardEvent) {
    const last = BOT_AVATAR_BACKGROUNDS.length - 1
    const steps: Partial<Record<string, number>> = {
      ArrowRight: current + 1,
      ArrowDown: current + 1,
      ArrowLeft: current - 1,
      ArrowUp: current - 1,
      Home: 0,
      End: last,
    }
    const next = steps[event.key]

    if (next === undefined) return
    event.preventDefault()
    const index = Math.min(Math.max(next, 0), last)

    onChange(BOT_AVATAR_BACKGROUNDS[index])
    tiles.current[index]?.focus()
  }

  return (
    <div className="flex flex-col gap-1.5">
      {!start && <span className="px-1 text-[12px] text-tertiary">{t('Background')}</span>}
      <div
        role="radiogroup"
        aria-label={t('Background')}
        onKeyDown={move}
        className={clsx('flex flex-wrap gap-1', !start && 'justify-center')}
      >
        {BOT_AVATAR_BACKGROUNDS.map((name, index) => {
          const selected = index === current
          const color = botAvatarBackgroundColor(name)

          return (
            <button
              key={name}
              ref={(node) => {
                tiles.current[index] = node
              }}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={botAvatarBackgroundLabel(name)}
              title={botAvatarBackgroundLabel(name)}
              tabIndex={selected ? 0 : -1}
              onClick={() => onChange(name)}
              className={clsx(
                'flex items-center justify-center outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-line-focus',
                dots ? 'size-5 rounded-full' : 'size-10 rounded-lg',
                !dots &&
                  (selected ? 'bg-state-selected ring-1 ring-line-focus' : 'hover:bg-state-hover'),
                dots && selected && 'ring-2 ring-line-focus ring-offset-2 ring-offset-main',
              )}
            >
              {/* White would vanish on a light dialog without its outline. */}
              <span
                className={clsx(
                  'rounded-full',
                  dots ? 'size-3.5' : 'size-6',
                  name === 'none' && 'border border-line-control',
                )}
                style={{ background: color }}
              />
            </button>
          )
        })}
      </div>
    </div>
  )
}
