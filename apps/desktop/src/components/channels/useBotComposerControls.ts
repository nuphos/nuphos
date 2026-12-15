import { useQuery } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'

import { runtimeStateOf, subscribeRuntimeStates } from '../../lib/agentRuntimeStates'
import { participantsQuery } from '../../lib/query/team'
import { currentModel } from '../agent/panel/creditNotice'
import { useSessionConfig } from '../agent/panel/useSessionConfig'
import { nameFrom } from '../agent/presenceReason'

import { botCallTarget } from './botCallTarget'
import { failedReplyNotice, offlineMembers, offlineNotice } from './botPresenceRuntime'
import { useBotRuntimeControl } from './useBotRuntimeControl'

import type { RuntimeControl } from '../agent/panel/RuntimeSelector'

/**
 * The Bot's runtime, for its details to pick, and what the chat's composer only reports about its
 * agent: offline, signed out or gone. A Bot's runtime and model are changed in its details, which
 * `openBot` opens for a group chat's member Bot.
 */
export function useBotComposerControls(
  args: Parameters<typeof useBotRuntimeControl>,
  openBot?: (bot: string) => void,
) {
  const [teamId, bot, owned, user, , chat] = args
  const runtime = useBotRuntimeControl(...args)
  const agents = bot ? [] : (chat?.agents ?? [])
  // An owner is named only from the people in the chat, as the Share card and mobile do, and
  // only for a member Bot that cannot reply, so only then is the chat's list read.
  const people = useQuery({
    ...participantsQuery(teamId, chat?.id ?? ''),
    enabled: Boolean(chat?.id) && offlineMembers(agents).length > 0,
  }).data?.participants
  const botState = useSyncExternalStore(subscribeRuntimeStates, () => runtimeStateOf(bot))
  // A Bot's own chat says why its last reply failed; a group chat, which member Bots cannot reply.
  const offlineAgent = bot
    ? failedReplyNotice(botState, owned, openBot && (() => openBot(bot)))
    : offlineNotice(agents, user.id, nameFrom(people), openBot)
  const model = useBoxModel(teamId, bot, runtime)
  let runtimeControl: RuntimeControl | undefined

  if (runtime)
    runtimeControl = {
      ...runtime,
      statusOnly: true,
      ...(model ? { model } : {}),
      ...(offlineAgent ? { offlineAgent } : {}),
    }
  else if (offlineAgent) runtimeControl = { value: null, offlineAgent, statusOnly: true }

  const callTarget =
    chat?.id !== undefined
      ? botCallTarget({
          teamId,
          channelId: chat.id,
          bot,
          title: chat.title ?? '',
          detail: chat.detail ?? null,
          chat: chat.chat,
          agents: chat.agents ?? [],
          botOwned: owned,
          runtimeControl,
        })
      : undefined

  return { runtime, runtimeControl, callTarget }
}

/**
 * The model a Bot on a Box's OpenCode answers with, so its chat can warn about the free credit
 * that model spends. A Bot's chat has no model picker, so this reads the Bot's own conversation,
 * and only there: no other agent has free credit to warn about.
 */
function useBoxModel(
  teamId: string,
  bot: string | undefined,
  runtime: RuntimeControl | undefined,
): string | undefined {
  const selected = runtime?.options?.find((instance) => instance.id === runtime.value?.id)
  const onBox = selected?.provider === 'opencode' && Boolean(selected.local?.box)
  const config = useSessionConfig(
    bot && onBox ? { sessionId: bot, teamId, runtimeId: selected.id } : undefined,
    false,
  )

  return onBox ? currentModel(config.data) : undefined
}
