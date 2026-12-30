import { SEALED_TEXT } from '@/lib/identity/encryption'
import { plainText } from '@/lib/push/turn-outcome'

import { agentMessages } from './db/shared'
import { parseMessageMetadata } from './message-metadata'
import { perTranscript } from './per-transcript'
import { withCurrentAgentNames } from './sender-names'

import type { AgentConversation } from './db/shared'

/**
 * A chat's newest message, for its list row's preview. `text` is plain text,
 * as a notification shows it, so no client renders markdown syntax; it is
 * empty when the message only carries files.
 * `from` names who sent it in a group chat, unless it was the viewer;
 * `mine` says the viewer sent it.
 * In an end-to-end encrypted team `text` is the sealed message's leading whole
 * envelopes, for the client to open and cut.
 */
export type LastMessage = { text: string; from?: string; mine?: true }

const PREVIEW_CHARS = 300
// Enough whole envelopes to open a preview's worth of text from.
const SEALED_PREVIEW_CHARS = 4096
const FILE_PARTS = new Set(['file', 'transfer-upload', 'transfer-download'])

type Part = { type?: unknown; text?: unknown; sealed?: boolean }

/** The newest message's preview parts, whoever is looking. */
const newestMessage = perTranscript(async (chat) => {
  const [message] = await agentMessages()
    // Skip a turn's tool-only messages, so the preview holds while an agent works.
    .find({
      sessionId: chat.sessionId,
      userId: chat.userId,
      'parts.type': { $in: ['text', ...FILE_PARTS] },
      // A system wake-up (a channel's new messages) is not something anyone said.
      'metadata.sender.type': { $ne: 'system' },
    })
    .sort({ index: -1 })
    .limit(1)
    // Only short text and file markers leave the database: a turn's tool output can be large.
    .project<{ parts?: Part[]; metadata?: unknown }>({
      _id: 0,
      metadata: 1,
      parts: {
        $map: {
          input: {
            $filter: {
              input: '$parts',
              cond: { $in: ['$$this.type', ['text', ...FILE_PARTS]] },
            },
          },
          in: {
            $let: {
              vars: { text: { $ifNull: ['$$this.text', ''] } },
              in: {
                $let: {
                  vars: { sealed: { $regexMatch: { input: '$$text', regex: SEALED_TEXT } } },
                  in: {
                    type: '$$this.type',
                    sealed: '$$sealed',
                    text: {
                      $substrCP: [
                        '$$text',
                        0,
                        { $cond: ['$$sealed', SEALED_PREVIEW_CHARS, PREVIEW_CHARS] },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      },
    })
    .toArray()

  if (!message) return
  const parts = message.parts ?? []

  return {
    // An agent's reply ends with its answer, so the last text says the most.
    last: parts.findLast(
      (part) => part.type === 'text' && typeof part.text === 'string' && part.text.trim(),
    ),
    files: parts.some((part) => FILE_PARTS.has(part.type as string)),
    metadata: message.metadata,
  }
})

export async function lastMessage(
  conversation: Pick<
    AgentConversation,
    'sessionId' | 'userId' | 'teamId' | 'transcriptUpdatedAt'
  > & { kind?: string },
  viewerId: string,
): Promise<LastMessage | undefined> {
  const message = await newestMessage(conversation)

  if (!message) return undefined
  const { last, files } = message

  if (!last && !files) return undefined
  const metadata = parseMessageMetadata(message.metadata)
  const mine = metadata?.sender.id === viewerId
  // Only a group chat's row names its sender, so only it looks the name up.
  const sender =
    conversation.kind === 'channel' && metadata && !mine
      ? (await withCurrentAgentNames([{ metadata }], conversation.teamId))[0]?.metadata.sender
      : undefined
  const from = sender && shortName(sender.type, sender.displayName)

  return {
    text: previewText(last),
    ...(from ? { from } : {}),
    ...(mine ? { mine: true as const } : {}),
  }
}

/** Plain text, or a sealed text's leading whole envelopes for the client to open and cut. */
function previewText(part: Part | undefined): string {
  const text = typeof part?.text === 'string' ? part.text : ''

  if (!part?.sealed) return plainText(text.slice(0, PREVIEW_CHARS))
  // The name of the conversation it is sealed for, if any, stays with the first.
  const envelopes = text.split(/(?<!:)(?=e2e1\.)/u)

  // The projection may have cut the last one, even inside its prefix.
  return (text.length < SEALED_PREVIEW_CHARS ? envelopes : envelopes.slice(0, -1)).join('')
}

/** A person by their first name, as iMessage does; an agent's title is its only name. */
function shortName(type: string, displayName: string): string {
  return type === 'user' ? (displayName.trim().split(/\s+/)[0] ?? displayName) : displayName
}
