import { t } from '../../i18n'
import { isBotRow } from '../../lib/agentAvatarChoices'
import { waitingInputRequests } from '../../lib/agentInputRequests'
import { emptyNavigation, pageLocationForNavigation } from '../../lib/appRoutes'
import {
  chatRowIndicator,
  runtimeTurnActive,
  runtimeBackgroundRunning,
} from '../../lib/runtimeExecution'
import { sidebarTaskState } from '../../lib/sidebarTaskState'
import { awaitsToolApproval, rowDot } from '../../lib/subAgentState'
import { botOfChannel } from '../channels/botChannel'
import { ChatIcon } from '../channels/channelParts'
import { canChangeGroupPhoto } from '../channels/canChangeGroupPhoto'
import { CallingBadge } from '../live-voice/CallPill'

import { chatPreview, chatTime } from './chat-preview'
import { chatRowAccess } from './chat-row-access'
import { chatRowIcon } from './chat-row-icon'
import { ChatRowStatus } from './ChatRowStatus'
import { PhoneViewingBadge } from './PhoneViewingBadge'
import { SessionResources } from './SessionResources'

import type { Item } from './types'
import type { AgentConversation } from '../../api'
import type { RuntimeExecution } from '../../lib/runtimeExecution'

/** Whether the row belongs on the Bots page (chats and Bots) rather than Tasks. */
export function onBotsPage(conversation: Pick<AgentConversation, 'avatar' | 'kind'>): boolean {
  return conversation.kind === 'channel' || isBotRow(conversation)
}

/** One chat row in the sidebar; the caller adds its row actions. */
export function chatSidebarItem({
  conversation,
  teamId,
  active,
  runtimeState,
  unread,
  picked,
}: {
  conversation: AgentConversation
  teamId: string
  active: boolean
  runtimeState: RuntimeExecution | undefined
  unread: boolean
  /** A face picked in this app since the list loaded (null: taken away), which wins. */
  picked?: string | null
}): Item {
  const isBot = isBotRow(conversation, picked)
  const waiting =
    waitingInputRequests(conversation).length > 0 ||
    Boolean(conversation.signInRequest) ||
    awaitsToolApproval(runtimeState)
  const dot = waiting ? 'waiting' : unread ? 'unread' : rowDot(conversation, runtimeState, unread)
  const status = <ChatRowStatus runtimeState={runtimeState} />

  return {
    key: `agent-session:${conversation.sessionId}`,
    label:
      conversation.title ||
      conversation.firstMessage ||
      // An unnamed chat is called by its other members; until anyone joins, this.
      (conversation.kind === 'channel' ? t('New Group Chat') : t('Untitled task')),
    ...chatRowIcon(conversation),
    preview: chatPreview(conversation.lastMessage, conversation.faces),
    ...(conversation.lastMessage?.mine && { previewMine: true }),
    lastActiveAt: conversation.lastActiveAt,
    unread,
    time: chatTime(conversation.lastActiveAt),
    description: (
      <SessionResources
        sessionId={conversation.sessionId}
        teamId={teamId}
        resources={conversation.linkedResources ?? []}
      />
    ),
    provider: conversation.agentRuntime,
    enabled: true,
    active,
    ...(conversation.kind === 'channel'
      ? {
          channel: true,
          botChannelOf: botOfChannel(conversation),
          channelAgentIds: conversation.agentSessionIds,
          ...(canChangeGroupPhoto(conversation) && {
            groupPhotoChat: { faces: conversation.faces, groupPhoto: conversation.groupPhoto },
          }),
        }
      : {}),
    ...(isBot
      ? {
          bot: true,
          face: (
            <ChatIcon
              faces={[
                {
                  id: conversation.sessionId,
                  name: conversation.title,
                  agent: {
                    avatar: conversation.avatar,
                    avatarBackground: conversation.avatarBackground,
                    provider: conversation.agentRuntime,
                  },
                },
              ]}
              title={conversation.title}
              sidebar
            />
          ),
        }
      : {}),
    ...chatRowAccess(conversation),
    ...(conversation.watching !== undefined ? { watching: conversation.watching } : {}),
    // A Bot stands on its own: even one an agent nested is a top-level Bot, never a sub-task.
    ...(conversation.parentSessionId && !isBot
      ? { parentKey: `agent-session:${conversation.parentSessionId}` }
      : {}),
    href: pageLocationForNavigation(
      emptyNavigation({ kind: 'team', teamId }, 'team.agent', {
        agentSessionId: conversation.sessionId,
      }),
    ).href,
    trailing: status,
    // A phone viewing this chat's dock tab shows here too, where the tab itself may be out of
    // sight. Not in the trailing slot: hover swaps that for the row's actions, hiding Stop.
    note: (
      <>
        <CallingBadge sessionId={conversation.sessionId} />
        <PhoneViewingBadge sessionId={conversation.sessionId} />
      </>
    ),
    // Only a status that shows: a folded parent shows the first one.
    foldedStatus: chatRowIndicator(runtimeState, false) === 'none' ? undefined : status,
    dot,
    taskState:
      isBot || conversation.kind === 'channel'
        ? undefined
        : sidebarTaskState({
            waiting,
            working:
              runtimeTurnActive(runtimeState ?? conversation.runtimeState) ||
              runtimeBackgroundRunning(runtimeState ?? conversation.runtimeState) ||
              Boolean(conversation.activeRun),
            unread,
          }),
    ...(conversation.workspace && { projectPath: conversation.workspace.path }),
  }
}
