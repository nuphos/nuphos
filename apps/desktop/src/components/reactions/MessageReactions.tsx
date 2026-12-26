import { Popover } from '@base-ui/react/popover'
import clsx from 'clsx'
import { EmojiPicker } from 'frimousse'
import { SmilePlus } from 'lucide-react'
import { useRef, useState } from 'react'

import { locale, t } from '../../i18n'
import { joinNames } from '../agent/joinNames'
import { Tooltip } from '../ui/tooltip'

import { emojiDataResolver, emojiLocale, loadEmojiData } from './emojiData'
import {
  reactedBy,
  recentReactions,
  rememberReaction,
  setReaction,
  shownReactions,
  useShownReactions,
} from './reactionStore'

import type { ReactionTarget } from './reactionStore'
import type { AgentMessageReaction } from '../../api'
import type { EmojiPickerListProps } from 'frimousse'
import type { RefObject } from 'react'

const resolveEmojiData = emojiDataResolver(locale)
// Start the bundled locale import before the popup mounts. A failed import
// evicts itself from the cache so opening the picker can retry.
const warmPicker = () => void loadEmojiData(locale).catch(() => {})

type ReactedMessage = { id: string; reactions?: AgentMessageReaction[] }

/**
 * A message's emoji reactions as chips: the emoji, how many, and who on hover. A chip the
 * viewer is in is marked, and clicking one adds or takes back the viewer's own. A reaction is
 * only shown: it answers no question and is apart from the 👍/👎 rating.
 */
export function ReactionChips({
  target,
  message,
  align = 'start',
}: {
  /** Absent where the viewer cannot react: the chips only show. */
  target?: ReactionTarget
  message: ReactedMessage
  align?: 'start' | 'end'
}) {
  const { id: messageId, reactions } = message
  const shown = useShownReactions(target?.sessionId ?? '', messageId, reactions)

  if (!shown.length) return null

  return (
    <div
      data-reactions=""
      // A post's time shows on hover; over its chips, who reacted shows instead.
      title=""
      className={clsx('flex max-w-full flex-wrap gap-1', align === 'end' && 'justify-end')}
    >
      {shown.map((group) => {
        const mine = target ? reactedBy(group, target.viewer) : false
        const names = group.by.map((by) =>
          by.type === target?.viewer.type && by.id === target.viewer.id ? t('You') : by.name,
        )

        return (
          <Tooltip
            key={group.emoji}
            content={t('{names} reacted with {emoji}', {
              names: joinNames(names),
              emoji: group.emoji,
            })}
            trigger={
              <button
                type="button"
                disabled={!target}
                aria-pressed={mine}
                aria-label={t('{names} reacted with {emoji}', {
                  names: joinNames(names),
                  emoji: group.emoji,
                })}
                onClick={() => target && void setReaction(target, messageId, group.emoji, !mine)}
                className={clsx(
                  'inline-flex h-7 items-center gap-0.5 rounded-full border px-2.5 text-[12px] tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-line-focus',
                  mine
                    ? 'border-transparent bg-data-1/10 text-link'
                    : 'border-line-control/60 text-secondary',
                  target && !mine && 'hover:bg-state-hover',
                )}
              />
            }
          >
            <span className="text-[14px] leading-none">{group.emoji}</span>
            <span className="min-w-[2ch] text-center">{group.by.length}</span>
          </Tooltip>
        )
      })}
      {target && (
        <AddReactionButton target={target} message={message} className="size-7 rounded-md" />
      )}
    </div>
  )
}

/** Opens the emoji picker; the emoji picked becomes the viewer's reaction. */
export function AddReactionButton({
  target,
  message,
  className,
}: {
  target: ReactionTarget
  message: ReactedMessage
  className?: string
}) {
  const { id: messageId, reactions } = message
  const [open, setOpen] = useState(false)
  // Opens on the search, so typing finds an emoji at once.
  const search = useRef<HTMLInputElement>(null)
  const pick = (emoji: string) => {
    setOpen(false)
    rememberReaction(emoji)
    const shown = shownReactions(target.sessionId, messageId, reactions)
    const group = shown.find((other) => other.emoji === emoji)

    // Picking one the viewer already gave keeps it: the chip takes it back.
    if (!group || !reactedBy(group, target.viewer)) void setReaction(target, messageId, emoji, true)
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        onPointerEnter={warmPicker}
        onFocus={warmPicker}
        title={t('Add reaction')}
        aria-label={t('Add reaction')}
        className={clsx(
          'inline-flex shrink-0 items-center justify-center text-tertiary transition-colors outline-none hover:bg-state-hover hover:text-main focus-visible:ring-1 focus-visible:ring-line-focus data-[popup-open]:bg-state-hover data-[popup-open]:text-main data-[popup-open]:opacity-100',
          className,
        )}
      >
        <SmilePlus className="size-3.5" strokeWidth={1.8} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="start" sideOffset={6} className="z-floating">
          <Popover.Popup
            initialFocus={search}
            style={{ transformOrigin: 'var(--transform-origin)' }}
            className="t-dropdown is-open rounded-lg border border-line-control/60 bg-main shadow-[0_10px_28px_-6px_rgba(0,0,0,0.6)] outline-none"
          >
            <ReactionPicker onPick={pick} search={search} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** The viewer's recent reactions, then every emoji with a search, named in the app's language. */
function ReactionPicker({
  onPick,
  search,
}: {
  onPick: (emoji: string) => void
  search: RefObject<HTMLInputElement | null>
}) {
  const [recent] = useState(recentReactions)

  return (
    <div className="flex w-[312px] flex-col" data-reaction-picker="">
      <div className="flex gap-0.5 border-b border-line-control/40 px-1.5 py-1.5">
        {recent.map((emoji) => (
          <button
            key={emoji}
            type="button"
            title={emoji}
            onClick={() => onPick(emoji)}
            className="flex size-7 items-center justify-center rounded-md text-base hover:bg-state-hover"
          >
            {emoji}
          </button>
        ))}
      </div>
      <EmojiPicker.Root
        locale={emojiLocale(locale)}
        resolveEmojiData={resolveEmojiData}
        columns={9}
        onEmojiSelect={({ emoji }) => onPick(emoji)}
        className="isolate flex h-[320px] flex-col"
      >
        <EmojiPicker.Search
          ref={search}
          placeholder={t('Search emoji')}
          className="z-10 mx-2 mt-2 appearance-none rounded-md border border-line-control/60 bg-transparent px-2.5 py-1.5 text-[13px] text-main outline-none placeholder:text-tertiary focus:border-line-focus"
        />
        <EmojiPicker.Viewport className="relative flex-1 outline-none">
          <EmojiPicker.Loading className="absolute inset-0 flex items-center justify-center text-[12px] text-tertiary">
            {t('Loading…')}
          </EmojiPicker.Loading>
          <EmojiPicker.Empty className="absolute inset-0 flex items-center justify-center text-[12px] text-tertiary">
            {t('No emoji found')}
          </EmojiPicker.Empty>
          <EmojiPicker.List className="select-none pb-1.5" components={pickerComponents} />
        </EmojiPicker.Viewport>
      </EmojiPicker.Root>
    </div>
  )
}

// Stable component types keep visible rows mounted when the message refreshes.
const pickerComponents: EmojiPickerListProps['components'] = {
  CategoryHeader: ({ category, ...props }) => (
    <div className="bg-main px-3 pt-2.5 pb-1 text-[11px] font-medium text-tertiary" {...props}>
      {category.label}
    </div>
  ),
  Row: ({ children, ...props }) => (
    <div className="scroll-my-1.5 px-1.5" {...props}>
      {children}
    </div>
  ),
  Emoji: ({ emoji, ...props }) => (
    <button
      className="flex size-8 items-center justify-center rounded-md text-lg data-[active]:bg-state-hover"
      {...props}
    >
      {emoji.emoji}
    </button>
  ),
}
