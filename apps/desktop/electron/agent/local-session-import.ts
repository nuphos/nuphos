// "Continue this local session on a team agent": one PUT that creates the
// conversation with the local log's turns already in it. The transcript endpoint
// only accepts a client-authored body while no conversation exists yet, so this
// is a one-shot import — every later turn belongs to the runtime.
import { randomUUID } from 'node:crypto'

import { readLocalSessionTranscript } from '../main/local-session-transcript.ts'
import { listLocalAgentSessions, validateLocalSessionSource } from '../main/local-sessions.ts'
import { sealTranscript } from '../vault/conversation.ts'

import { callJson, teamQuery } from './http.ts'

import type { ImportedTranscript } from '../main/local-session-transcript.ts'
import type { LocalAgentSessionInfo } from '../main/local-sessions.ts'
import type { AgentProvider } from '../../src/types/runtime.ts'

export type LocalSessionImportResult = {
  sessionId: string
  title: string
  messageCount: number
  /** Turns the import caps left out of the front of the transcript. */
  dropped: number
  /** Side sessions imported under it, at any depth. */
  children: number
  /** Side sessions that could not be imported; what they started nests one level up. */
  failed: number
}

type ImportTarget = {
  teamId: string
  runtimeId: string
  agentRuntime: AgentProvider
  permissionMode: 'auto' | 'bypass'
}

export async function importLocalSession(
  args: ImportTarget & {
    source: string
    /** The `id` of a session `listLocalAgentSessions` returned. */
    id: string
    /** Also import the side sessions Claude Desktop started from it, nested under it. */
    withChildren?: boolean
  },
): Promise<LocalSessionImportResult> {
  const source = validateLocalSessionSource(args.source)
  // Never open a path the renderer names: re-list the sessions and import one of
  // those. The set main itself just enumerated is the whole allow-list, so there
  // is no path to canonicalize or contain.
  const sessions = new Map(
    (await listLocalAgentSessions(source)).map((entry) => [entry.id, entry] as const),
  )
  const session = sessions.get(args.id)

  if (!session) {
    throw new Error('That session is no longer one of this computer’s recent sessions.')
  }
  sessions.delete(session.id)
  const imported = await importOne(session, args)
  let children = 0
  let failed = 0
  // Parents first, so each child nests under a conversation that exists.
  const queue = args.withChildren
    ? (session.children ?? []).map((id) => ({ id, parentSessionId: imported.sessionId }))
    : []

  for (const next of queue) {
    const child = sessions.get(next.id)

    if (!child) continue
    sessions.delete(next.id)
    // The root already exists, so a failure here must not read as a failed import.
    const sessionId = await importChild(child, next.parentSessionId, args).catch(() => null)

    if (sessionId) children += 1
    else failed += 1
    queue.push(
      ...(child.children ?? []).map((id) => ({
        id,
        parentSessionId: sessionId ?? next.parentSessionId,
      })),
    )
  }

  return { ...imported, children, failed }
}

async function importChild(
  session: LocalAgentSessionInfo,
  parentSessionId: string,
  args: ImportTarget,
): Promise<string> {
  const { sessionId } = await importOne(session, args)

  await callJson(
    'PUT',
    `/agent/conversations/${encodeURIComponent(sessionId)}/parent${teamQuery(args.teamId)}`,
    { parentSessionId },
  )

  return sessionId
}

async function importOne(
  session: LocalAgentSessionInfo,
  args: ImportTarget,
): Promise<Omit<LocalSessionImportResult, 'children' | 'failed'>> {
  const transcript: ImportedTranscript = await readLocalSessionTranscript(
    session.source,
    session.path,
  )

  if (transcript.messages.length === 0) {
    throw new Error('This session has no messages to import.')
  }
  const sessionId = randomUUID()

  await callJson<{ ok: boolean }>(
    'PUT',
    `/agent/conversations/${encodeURIComponent(sessionId)}/transcript${teamQuery(args.teamId)}`,
    {
      ...(await sealTranscript(args.teamId, sessionId, {
        title: transcript.title,
        messages: transcript.messages,
      })),
      agentRuntime: args.agentRuntime,
      runtimeId: args.runtimeId,
      permissionMode: args.permissionMode,
      import: true,
    },
  )

  return {
    sessionId,
    title: transcript.title,
    messageCount: transcript.messages.length,
    dropped: transcript.dropped,
  }
}
