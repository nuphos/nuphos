import { BSON } from 'mongodb'

import { redactSignedTokens } from '@/lib/claude-code-preview/signed-token-redaction'
import { SEALED_TEXT } from '@/lib/identity/encryption'
import { findSecrets, redactTokenShapes } from '@/lib/secrets/scan'
import { redactTokenShapesIn } from '@/lib/secrets/scan-value'
import { mapStrings } from '@/lib/secrets/shown-text'

import { preserveRuntimeToolResults, runtimeToolResults } from './transcript-runtime-tool-results'
import { withoutToolOutputs } from './transcript-tool-output'

import type { AgentMessage } from './shared'
import type { ConversationTranscriptSync } from './transcript-types'
import type { MessageMetadata } from '@/lib/agent/message-metadata'

/** Every field a message write sets, read back to compare against it. */
export const STORED_MESSAGE_FIELDS = {
  _id: 1,
  index: 1,
  messageId: 1,
  role: 1,
  parts: 1,
  metadata: 1,
  origin: 1,
  turnOrigin: 1,
  turnKind: 1,
}

// The driver writes an undefined field as null (ignoreUndefined: false).
const AS_STORED = { ignoreUndefined: false }

/** Every field the write would set already holds that value, as BSON stores it. */
function alreadyStored(stored: AgentMessage | undefined, fields: Record<string, unknown>): boolean {
  if (!stored) return false
  const current = stored as unknown as Record<string, unknown>

  return Object.entries(fields).every(([key, value]) =>
    Buffer.from(BSON.serialize({ value }, AS_STORED)).equals(
      BSON.serialize({ value: current[key] }, AS_STORED),
    ),
  )
}

// Chunks can split a token, so redact once the message is assembled. Well-known key shapes, a net
// for a secret printed by mistake, are looked for in the decoded strings: the provider rules cannot
// tell where a token starts after a JSON escape.
export async function redacted(parts: unknown[], sealed: boolean): Promise<unknown[]> {
  const json = JSON.stringify(parts)
  const clean = redactSignedTokens(json)

  if (clean === json) {
    const decoded = stringsIn(parts).join('\n')

    if ((await findSecrets(decoded, 'tokenShapes')).length === 0) return parts
  }

  // Per string, so a match can never span two JSON values. In an end-to-end encrypted team a
  // string that is nothing but ciphertext is kept: rewriting it would destroy it.
  return (await mapStrings(JSON.parse(clean), async (text) =>
    sealed && SEALED_TEXT.test(text) ? text : redactTokenShapes(text),
  )) as unknown[]
}

function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (!value || typeof value !== 'object') return []

  return Object.entries(value).flatMap(([key, item]) => [key, ...stringsIn(item)])
}

/**
 * Upserts for the transcript, skipping messages already stored as they would
 * be written. A long conversation used to rewrite every message on every send.
 */
export async function messageWrites(
  data: ConversationTranscriptSync,
  stored: {
    attribution: Map<
      string,
      { metadata: MessageMetadata; role: 'user' | 'assistant'; parts: unknown[] }
    >
    runtimeToolParts: unknown[]
    /** Stored docs already at their incoming index. */
    storedAt: Map<number, AgentMessage>
    now: Date
    /** Index of the first message in `data.messages`. */
    offset?: number
    /** The team is end-to-end encrypted. */
    sealed?: boolean
  },
) {
  const { attribution, runtimeToolParts, storedAt, now, offset = 0, sealed = false } = stored
  // Once per sync: rebuilt per message, this scanned every stored part for
  // every message and stalled the event loop for seconds on long conversations.
  const results = runtimeToolResults(runtimeToolParts)

  const writes = []

  for (const [position, message] of data.messages.entries()) {
    const index = offset + position
    const metadata = attribution.get(message.id)?.metadata ?? message.metadata
    const fields = {
      // Names and quoted text are people's words too.
      ...(metadata ? { metadata: (await redacted([metadata], sealed))[0] as MessageMetadata } : {}),
      messageId: message.id,
      role: attribution.get(message.id)?.role ?? message.role,
      // The live stream's pass runs too: it reads a secret together with its field name.
      parts: redactTokenShapesIn(
        await redacted(
          withoutToolOutputs(
            preserveRuntimeToolResults(
              attribution.get(message.id)?.role === 'user'
                ? attribution.get(message.id)!.parts
                : message.parts,
              results,
            ),
          ),
          sealed,
        ),
        sealed,
      ),
      // Only ever set, never unset: a re-sync that rebuilt history
      // without the bridge context must not erase where the message
      // originally came from.
      ...(message.origin ? { origin: message.origin } : {}),
      ...(message.turnOrigin === 'autonomous' ? { turnOrigin: 'autonomous' as const } : {}),
      ...(message.turnKind === 'plan-approval' ? { turnKind: 'plan-approval' as const } : {}),
    }

    if (alreadyStored(storedAt.get(index), fields)) continue
    writes.push({
      updateOne: {
        filter: { sessionId: data.sessionId, userId: data.userId, index },
        update: {
          $set: { ...fields, updatedAt: now },
          $setOnInsert: { sessionId: data.sessionId, userId: data.userId, index, createdAt: now },
        },
        upsert: true,
      },
    })
  }

  return writes
}
