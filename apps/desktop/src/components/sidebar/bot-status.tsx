import { runtimeTypingIn } from '../../lib/runtimeExecution'
import { ChatIcon } from '../channels/channelParts'

import { activityOf } from './bot-activity'
import { BotStatusLine, TypingPreview } from './bot-status-line'
import { ChatRowStatus } from './ChatRowStatus'

import type { Run } from './bot-activity'
import type { Item } from './types'
import type { ChannelFace } from '../../api/agent-types'

/**
 * The row for one Bot's chat. While the Bot or any of its sub-agents works,
 * its face plays its idle loop. The preview line is the chat's newest post, or the
 * typing dots exactly while the chat shows them (a sub-agent's work never does).
 * Its sub-agents nest under it as every Task does (see `withChatSections`).
 */
export function botChatRow({
  chat,
  faces,
  bot,
  kids,
  unread,
}: {
  chat: Item
  faces: ChannelFace[] | undefined
  bot: Run | undefined
  kids: Run[]
  unread: boolean
}): Item {
  // A sub-agent at work is the Bot at work.
  const activity = activityOf(bot, kids)
  const busy = activity.kind === 'working' || activity.kind === 'background'
  const typing =
    Boolean(chat.channel) &&
    runtimeTypingIn(bot?.runtimeState, chat.key.replace('agent-session:', ''))
  // A question is the Inbox's and a failure the alert mark's: the preview stays the chat's newest post.
  // Setup is said here only until its chat is opened; after that its questions wait in that chat.
  const status =
    activity.kind === 'onboarding' && bot?.conversation.botOnboarding === 'pending' ? (
      <BotStatusLine activity={activity} />
    ) : undefined
  const previewNode = status ?? (typing ? <TypingPreview /> : undefined)
  // A Bot with no chat yet is listed by its own session, which has no chat faces: its own face.
  const face: ChannelFace[] | undefined =
    faces ??
    (bot?.conversation.avatar
      ? [
          {
            id: bot.conversation.sessionId,
            name: bot.conversation.title,
            agent: {
              avatar: bot.conversation.avatar,
              avatarBackground: bot.conversation.avatarBackground,
              provider: bot.conversation.agentRuntime,
            },
          },
        ]
      : undefined)

  return {
    ...chat,
    // Only the face says the Bot works: not the spinner its own session shows when folded.
    foldedStatus: undefined,
    // A question wins over an unread post, as on a chat's row; reading clears only the unread one.
    dot: activity.kind === 'asking' ? 'waiting' : unread ? 'unread' : null,
    // The motion says "working"; the mark keeps only what asks for attention.
    // Unset otherwise, so a pinned face can show the row's dot in its place.
    trailing:
      activity.kind === 'error' ? <ChatRowStatus runtimeState={bot?.runtimeState} /> : undefined,
    // Bots draws a Bot with no chat by its face, so the loop takes that place too.
    ...(busy && {
      iconNode: <ChatIcon faces={face} title={chat.label} sidebar looping />,
      ...(chat.face && { face: <ChatIcon faces={face} title={chat.label} sidebar looping /> }),
    }),
    ...(previewNode && { previewNode }),
    typing,
  }
}
