import { createHash } from 'node:crypto'

import { z } from 'zod'

import { agentMessages, getConversationBySessionId } from '@/lib/agent/db'
import { toolNameOf } from '@/lib/agent/db/transcript-tool-output'
import { getLiveTurn } from '@/lib/agent/live-turn'
import { plaintextRefused } from '@/lib/team-encryption'

import type { AgentConversation } from '@/lib/agent/db'

export const ARTIFACT_PART = 'tool-render_artifact'

const artifactRef = z
  .object({
    artifactId: z.string().min(1).max(64).describe('The artifactId you gave render_artifact.'),
    threadId: z
      .string()
      .min(1)
      .optional()
      .describe(
        'The Bot or Task that rendered it, when not you: one of your owner’s, such as a Task you delegated to.',
      ),
  })
  .strict()

type ArtifactRef = z.infer<typeof artifactRef>

export const artifactsField = z
  .array(artifactRef)
  .max(5)
  .describe(
    'Artifacts to show on the post: cards everyone in the chat opens in place. Send a report this way, not as a file.',
  )

/** A `render_artifact` call as a chat post carries it: the input is the artifact. */
type ArtifactPart = {
  type: typeof ARTIFACT_PART
  toolCallId: string
  state: 'output-available'
  input: unknown
}

const artifactPart = (toolCallId: string, input: unknown): ArtifactPart => ({
  type: ARTIFACT_PART,
  toolCallId,
  state: 'output-available',
  input,
})

const isFor = (input: unknown, artifactId: string) =>
  (input as { artifactId?: unknown } | undefined)?.artifactId === artifactId

/**
 * Versions group by artifactId alone, so another conversation's gets its own. The
 * chat's only Bot keeps the id its turn cards show.
 */
function keptApart(part: ArtifactPart, source: string, self: string, channel: AgentConversation) {
  if (source === self && channel.agentSessionIds?.join() === self) return part
  const input = part.input as { artifactId: string }
  // Hashed with the whole id, so two long ids cut to one prefix stay apart too.
  const tag = createHash('sha256').update(`${source}/${input.artifactId}`).digest('hex').slice(0, 8)

  // 64 characters at most, which is what a client accepts.
  return { ...part, input: { ...input, artifactId: `${input.artifactId.slice(0, 55)}-${tag}` } }
}

/** The newest version the conversation rendered: in its running turn, else stored. */
async function latestArtifact(source: AgentConversation, artifactId: string) {
  const live = await getLiveTurn(source.userId, source.sessionId)
  const running = live?.parts.findLast(
    (part) =>
      part.type === 'tool' &&
      part.name === 'render_artifact' &&
      // One still running has no output yet.
      part.output !== undefined &&
      !part.failed &&
      isFor(part.input, artifactId),
  )

  if (running?.type === 'tool') return artifactPart(running.id, running.input)

  const [message] = await agentMessages()
    .find({
      sessionId: source.sessionId,
      userId: source.userId,
      parts: { $elemMatch: { 'input.artifactId': artifactId, state: 'output-available' } },
    })
    .sort({ index: -1 })
    .limit(1)
    .toArray()
  // A saved turn stores a call as `tool` with its `toolName`, an older one as `tool-<name>`.
  const stored = (message?.parts as Record<string, unknown>[] | undefined)?.findLast(
    (part) =>
      toolNameOf(part) === 'render_artifact' &&
      part.state === 'output-available' &&
      isFor(part.input, artifactId),
  )

  return stored && artifactPart(stored.toolCallId as string, stored.input)
}

/**
 * Copies of the artifacts a post sends. A copy, so everyone in the chat opens it
 * whether or not they may read the conversation that rendered it.
 */
export async function agentArtifactParts(
  self: AgentConversation,
  channel: AgentConversation,
  teamId: string,
  refs: ArtifactRef[],
): Promise<ArtifactPart[]> {
  if (refs.length === 0) return []
  if (channel.external)
    throw new Error('This chat shows no artifacts. Attach the content as a file instead.')
  if (await plaintextRefused(teamId, refs))
    throw new Error('A chat cannot carry an artifact in an end-to-end encrypted team yet.')

  const parts = await Promise.all(
    refs.map(async ({ artifactId, threadId }) => {
      const source = threadId ? await getConversationBySessionId(threadId) : self

      if (!source || source.userId !== self.userId || source.teamId !== self.teamId)
        throw new Error(`Conversation ${String(threadId)} is not one of your owner’s.`)
      const part = await latestArtifact(source, artifactId)

      if (!part)
        throw new Error(
          `No artifact "${artifactId}" in conversation ${source.sessionId}. ` +
            'Pass the threadId of the one that rendered it.',
        )

      return keptApart(part, source.sessionId, self.sessionId, channel)
    }),
  )

  // Naming one twice sends one card.
  return [...new Map(parts.map((part) => [part.toolCallId, part])).values()]
}
