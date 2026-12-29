import { ChevronRight } from 'lucide-react'
import { useRef } from 'react'

import { useWorkspacePane } from '../../app/workspace/WorkspacePaneContext'
import { t } from '../../i18n'
import { setBotDetailsOpen, useBotDetailsOpen } from '../../lib/botDetailsPanel'
import { useChatSummaryShortcut } from '../agent/summary/useChatSummaryShortcut'
import { Kbd } from '../ui/kbd'
import { Tooltip } from '../ui/tooltip'

import { ChatHeaderIcon } from './channelParts'

import type { ChannelFace } from '../../api'

/** A Bot chat's face and name: one button for the Bot's details beside the chat, as ⌘I is. */
export function BotDetailsToggle({
  bot,
  faces,
  title,
  visible,
}: {
  bot: string
  faces?: ChannelFace[]
  title: string
  visible: boolean
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const open = useBotDetailsOpen(bot)
  const paneActive = useWorkspacePane()?.active !== false

  // A Task opened over the chat leaves it inert and takes ⌘I for its own panel.
  useChatSummaryShortcut(visible && paneActive, () => {
    if (ref.current?.closest('[inert]')) return false
    setBotDetailsOpen(bot, !open)

    return true
  })

  // The heading clips what overflows it, so the button stays inside it; a chevron says it opens
  // something, and points back once it has.
  return (
    <Tooltip
      side="bottom"
      content={
        <span className="flex items-center gap-2">
          {t('Bot details')}
          <Kbd combo="mod+i" />
        </span>
      }
    >
      <button
        ref={ref}
        type="button"
        data-summary-toggle
        aria-expanded={open}
        aria-label={t('Bot details')}
        onClick={() => setBotDetailsOpen(bot, !open)}
        className="group titlebar-no-drag flex h-7 min-w-0 shrink items-center gap-1.5 rounded-lg pr-1.5 pl-1 text-main outline-none hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-line-focus aria-expanded:bg-state-selected"
      >
        <ChatHeaderIcon faces={faces} title={title} loading={false} />
        <span className="ml-0.5 min-w-0 truncate">{title}</span>
        <ChevronRight
          aria-hidden
          className="size-3.5 shrink-0 text-tertiary transition-transform group-hover:text-secondary group-aria-expanded:rotate-180 group-aria-expanded:text-secondary motion-reduce:transition-none"
        />
      </button>
    </Tooltip>
  )
}
