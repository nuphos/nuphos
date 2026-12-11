import { chatTime } from '../../components/sidebar/chat-preview.ts'
import { t } from '../../i18n/index.ts'

import type { TeamBoardSummary } from '../../api/team-board-types'

/**
 * What a row shows around the board's name: a mark in its own box, a quiet line
 * under the name, and a figure at the right — when the board last changed, the
 * one figure the Boards API's list carries. A pure read of the summary.
 */
export type TeamBoardCard = {
  icon: 'bot' | 'board'
  /** The grey line under the name: the Bot it belongs to, or what the board is. */
  kind: string
  /** The right-hand column: a value over the word for what it measures. */
  headline: { value: string; label: string } | null
}

export function teamBoardCard(
  board: TeamBoardSummary,
  botTitle: string | null,
  now?: Date,
): TeamBoardCard {
  const when = chatTime(board.updatedAt, now)

  return {
    icon: board.botId ? 'bot' : 'board',
    // The Bot's own name when the team's chats know it, so the row says whose
    // board this is rather than repeating the heading above it.
    kind: botTitle ?? (board.botId ? t('Bot Board') : t('Team Board')),
    headline: when ? { value: when, label: t('Updated') } : null,
  }
}
