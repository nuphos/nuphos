import type { MessageMetadata } from './message-metadata'

/** Typed origin of a system message the backend sends. Wire `sender.id` derives from this. */
export type SystemSenderOrigin =
  | { kind: 'github' }
  | { kind: 'meeting'; botId: string }
  | { kind: 'scheduled-work'; reminderId: string }
  | { kind: 'reminder'; reminderId: string }
  | { kind: 'trigger'; triggerId: string }
  | { kind: 'channel'; channelId: string }
  | { kind: 'slack-channel'; channelId: string }
  | { kind: 'board'; boardId: string }
  | { kind: 'nuphos'; subkind?: string }

/** Result of parsing a stored system `sender.id`; unrecognized prefixes become `unknown`. */
export type ParsedSystemSenderOrigin = SystemSenderOrigin | { kind: 'unknown'; id: string }

/** Derive the wire `sender.id` string from a typed system sender origin. */
export function systemSenderId(origin: SystemSenderOrigin): string {
  switch (origin.kind) {
    case 'github':
      return 'github'
    case 'meeting':
      return `meeting:${origin.botId}`
    case 'scheduled-work':
      return `scheduled-work:${origin.reminderId}`
    case 'reminder':
      return `reminder:${origin.reminderId}`
    case 'trigger':
      return `trigger:${origin.triggerId}`
    case 'channel':
      return `channel:${origin.channelId}`
    case 'slack-channel':
      return `slack-channel:${origin.channelId}`
    case 'board':
      return `board:${origin.boardId}`
    case 'nuphos':
      return origin.subkind ? `nuphos:${origin.subkind}` : 'nuphos'
  }
}

function afterPrefix(senderId: string, prefix: string): string | undefined {
  return senderId.startsWith(prefix) ? senderId.slice(prefix.length) || undefined : undefined
}

/** Parse a stored system `sender.id` back into its typed origin. */
export function parseSystemSenderOrigin(senderId: string): ParsedSystemSenderOrigin {
  if (senderId === 'github') return { kind: 'github' }
  if (senderId === 'nuphos') return { kind: 'nuphos' }

  const nuphosSubkind = afterPrefix(senderId, 'nuphos:')

  if (nuphosSubkind) return { kind: 'nuphos', subkind: nuphosSubkind }

  const meetingBotId = afterPrefix(senderId, 'meeting:')

  if (meetingBotId) return { kind: 'meeting', botId: meetingBotId }

  const scheduledWorkId = afterPrefix(senderId, 'scheduled-work:')

  if (scheduledWorkId) return { kind: 'scheduled-work', reminderId: scheduledWorkId }

  const reminderId = afterPrefix(senderId, 'reminder:')

  if (reminderId) return { kind: 'reminder', reminderId }

  const triggerId = afterPrefix(senderId, 'trigger:')

  if (triggerId) return { kind: 'trigger', triggerId }

  const channelId = afterPrefix(senderId, 'channel:')

  if (channelId) return { kind: 'channel', channelId }

  const slackChannelId = afterPrefix(senderId, 'slack-channel:')

  if (slackChannelId) return { kind: 'slack-channel', channelId: slackChannelId }

  const boardId = afterPrefix(senderId, 'board:')

  if (boardId) return { kind: 'board', boardId }

  return { kind: 'unknown', id: senderId }
}

/** Who a turn no person typed is from: a Trigger, a channel, GitHub, a meeting, or Nuphos itself. */
export function systemSender(
  origin: SystemSenderOrigin,
  displayName: string,
  resourceUrl?: string,
): MessageMetadata {
  return {
    version: 1,
    sender: { type: 'system', id: systemSenderId(origin), displayName },
    source: 'agent.resource',
    ...(resourceUrl ? { resourceUrl } : {}),
    sentAt: new Date().toISOString(),
  }
}
