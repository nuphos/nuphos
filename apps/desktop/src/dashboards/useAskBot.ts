import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'

import { openBotChannel } from '../components/channels/botChannel'
import { seedChannelComposer } from '../components/channels/channelSeed'
import { agentSessionsQuery } from '../components/sidebar/agentSessions'
import { setSidebarMode } from '../components/sidebar/sidebarModeStore'
import { AGENT_SESSIONS_POLL_MS } from '../components/sidebar/state'
import { useStableCallback } from '../hooks/useStableCallback'
import { isBotRow, useAgentAvatarPicks } from '../lib/agentAvatarChoices'

import { askableBots, askBotMenu, readAskBot, rememberAskBot } from './askBot'

import type { AskableBot } from './askBot'
import type { AskBotChoices } from './AskBotMenuItems'

/**
 * The Bots a dashboard's panels can be asked about, and the ask itself: it opens
 * the Bot's chat with `prompt` in its composer, unsent, and remembers the Bot
 * for this dashboard. No menu until the Bots load, or without a team or a way to open a chat.
 */
export function useAskBot(
  teamId: string,
  dashboardId: string,
  onOpenConversation: ((sessionId: string) => void) | undefined,
) {
  // The listing is team-scoped: without a team the backend refuses it.
  const { data: rows } = useQuery({
    ...agentSessionsQuery(teamId),
    enabled: teamId !== '',
    refetchInterval: AGENT_SESSIONS_POLL_MS,
  })
  const picks = useAgentAvatarPicks()
  const [picked, setPicked] = useState<{ dashboardId: string; botId: string } | null>(null)
  const rememberedId = picked?.dashboardId === dashboardId ? picked.botId : readAskBot(dashboardId)
  const menu = useMemo<AskBotChoices | undefined>(() => {
    if (!rows || !onOpenConversation) return

    return askBotMenu(
      askableBots(rows, (row) => isBotRow(row, picks.get(row.sessionId))),
      rememberedId,
    )
  }, [rows, picks, rememberedId, onOpenConversation])
  const ask = useStableCallback((bot: AskableBot, prompt: string) => {
    if (!onOpenConversation) return
    rememberAskBot(dashboardId, bot.id)
    setPicked({ dashboardId, botId: bot.id })
    openBotChannel(teamId, bot.id, (key) => {
      const chatId = key.replace(/^agent-session:/, '')

      seedChannelComposer(chatId, prompt)
      setSidebarMode(teamId, 0)
      onOpenConversation(chatId)
    })
  })

  return { menu, ask }
}
