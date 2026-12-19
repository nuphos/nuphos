import clsx from 'clsx'
import { useRef, useState } from 'react'

import { t } from '../../i18n'
import { BOT_AVATARS, botAvatarLabel, botAvatarName } from '../../lib/botAvatars'

import { BotAvatarImage } from './BotAvatarImage'

import type { BotAvatarFile } from '../../lib/botAvatars'
import type React from 'react'

/** Every bot avatar this team may pick as one radio group; arrow keys move through the grid. */
export function AgentAvatarGrid({
  value,
  onChange,
  onPreview,
  columns = 7,
  start = false,
  hidden,
}: {
  /** Absent when no character is picked, as for a Bot wearing a photo. */
  value?: BotAvatarFile
  onChange: (file: BotAvatarFile) => void
  /** The avatar under the pointer, or null once it leaves the grid. */
  onPreview: (file: BotAvatarFile | null) => void
  columns?: number
  /** Lines the grid up with the fields above it instead of centring it. */
  start?: boolean
  /** Names this team cannot pick, left out of the grid. */
  hidden?: ReadonlySet<string>
}) {
  const tiles = useRef<(HTMLButtonElement | null)[]>([])
  const files = BOT_AVATARS.filter((file) => !hidden?.has(botAvatarName(file)))
  const [focused, setFocused] = useState(value ? Math.max(files.indexOf(value), 0) : 0)

  function move(event: React.KeyboardEvent) {
    const last = files.length - 1
    const steps: Partial<Record<string, number>> = {
      ArrowRight: focused + 1,
      ArrowLeft: focused - 1,
      ArrowDown: focused + columns,
      ArrowUp: focused - columns,
      Home: 0,
      End: last,
    }
    const next = steps[event.key]

    if (next === undefined) return
    event.preventDefault()
    const index = Math.min(Math.max(next, 0), last)

    // Radio groups select as focus moves, so the preview follows the keys.
    setFocused(index)
    onChange(files[index])
    tiles.current[index]?.focus()
  }

  return (
    <div
      role="radiogroup"
      aria-label={t('Avatar')}
      onKeyDown={move}
      onPointerLeave={() => onPreview(null)}
      className={clsx('grid gap-1', !start && 'justify-center')}
      style={{ gridTemplateColumns: `repeat(${String(columns)}, 2.5rem)` }}
    >
      {files.map((file, index) => {
        const selected = file === value

        return (
          <button
            key={file}
            ref={(node) => {
              tiles.current[index] = node
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={botAvatarLabel(file)}
            title={botAvatarLabel(file)}
            tabIndex={selected || (!value && index === 0) ? 0 : -1}
            onFocus={() => setFocused(index)}
            onPointerEnter={() => onPreview(file)}
            onClick={() => onChange(file)}
            className={clsx(
              'group/tile flex size-10 items-center justify-center rounded-lg outline-none transition-colors duration-150 focus-visible:ring-1 focus-visible:ring-line-focus',
              selected ? 'bg-state-selected ring-1 ring-line-focus' : 'hover:bg-state-hover',
            )}
          >
            <BotAvatarImage
              file={file}
              className="size-8 object-contain transition-transform duration-150 ease-out group-hover/tile:scale-110 motion-reduce:transition-none motion-reduce:group-hover/tile:scale-100"
            />
          </button>
        )
      })}
    </div>
  )
}
