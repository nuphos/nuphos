import type { AgentConversation } from '../../api'

/** Only its owner changes a group chat's photo, and a Slack channel's photo is Slack's. */
export function canChangeGroupPhoto(chat: Pick<AgentConversation, 'isOwner' | 'external'>) {
  return Boolean(chat.isOwner && !chat.external)
}
