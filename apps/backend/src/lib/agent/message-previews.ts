import { trustedAvatarURL } from '../identity/avatar-url'

import type { ChannelPostPreview, MessageMetadata } from './message-metadata'

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value !== ''

const SENDER_TYPES = ['user', 'agent', 'system'] as const

export function parseChannelPost(value: unknown): ChannelPostPreview | undefined {
  const p = (value ?? {}) as Partial<ChannelPostPreview>
  const s = p.sender

  if (!nonEmpty(p.id) || typeof p.text !== 'string' || !Number.isInteger(p.more)) return undefined
  if (!s || !SENDER_TYPES.includes(s.type) || !nonEmpty(s.id) || typeof s.displayName !== 'string')
    return undefined

  return {
    id: p.id,
    sender: {
      type: s.type,
      id: s.id,
      displayName: s.displayName,
      ...(trustedAvatarURL(s.avatarURL) ? { avatarURL: s.avatarURL } : {}),
      ...(nonEmpty(s.agentRuntime) ? { agentRuntime: s.agentRuntime } : {}),
    },
    text: p.text,
    more: Math.max(0, p.more!),
  }
}

export function answeredCardPreview(m: Partial<MessageMetadata>) {
  if (m.source !== 'agent.resource' || m.sender?.id !== 'nuphos:decision') return {}
  const card = m.answeredCard

  if (!Array.isArray(card?.options)) return {}
  if (
    !card.options.every(
      (row) => Array.isArray(row) && row.every((item) => typeof item === 'string'),
    )
  )
    return {}

  return {
    answeredCard: {
      ...(typeof card.body === 'string' ? { body: card.body } : {}),
      options: card.options,
    },
  }
}
