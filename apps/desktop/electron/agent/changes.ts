// Which of a team's conversations changed, as the backend pushes it (#3523), passed to every
// window so a chat on screen reads again at once instead of on its next poll.
import { CLIENT_VERSION_HEADER, CLIENT_VERSION_VALUE } from '../client-version.ts'

import { agentAccount } from './http.ts'
import { broadcast } from './notify.ts'
import { abortableSleep } from './stream-errors.ts'

/**
 * `sessionId` null with `connected`: the stream came up (whatever is on screen reads again)
 * or went down (the team's chats poll until it is back).
 */
export type AgentChange = {
  teamId: string
  sessionId: string | null
  connected?: boolean
  groupPhotoChanged?: boolean
}
/** A team Board whose page, metadata or items changed, on the same stream. */
export type TeamBoardChange = { teamId: string; boardId?: string }

// The backend's heartbeat is 5 s: three missed is a dead stream.
const SILENT_MS = 15_000
const followed = new Map<string, AbortController>()
// Teams whose stream is up, so a window that asks later hears so too.
const up = new Set<string>()

/** Follows a team's changes until `unfollowAgentChanges`, reconnecting as long as it takes. */
export function followAgentChanges(teamId: string) {
  if (followed.has(teamId)) {
    if (up.has(teamId))
      broadcast('agent:changes', { teamId, sessionId: null, connected: true } satisfies AgentChange)

    return
  }
  const ac = new AbortController()

  followed.set(teamId, ac)
  void follow(teamId, ac.signal)
}

export function unfollowAgentChanges(teamId: string) {
  followed.get(teamId)?.abort()
  followed.delete(teamId)
}

async function follow(teamId: string, signal: AbortSignal) {
  let failures = 0

  while (!signal.aborted) {
    let connected = false
    const outcome = await listen(teamId, signal, () => {
      connected = true
      failures = 0
    }).catch(() => 'failed' as const)

    up.delete(teamId)
    if (connected)
      broadcast('agent:changes', {
        teamId,
        sessionId: null,
        connected: false,
      } satisfies AgentChange)
    // Version compatibility only: a backend without the push (before #3906, the first backend
    // release after 0.145.4) has no such route; its chats keep polling. Deleted in #3914.
    if (outcome === 'unsupported') {
      followed.delete(teamId)

      return
    }
    // The team was deleted or this account left it: asking again is refused every time. A window
    // that shows the team again follows it again.
    if (outcome === 'refused') {
      followed.delete(teamId)

      return
    }
    failures += 1
    await abortableSleep(Math.min(30_000, 500 * 2 ** failures), signal).catch(() => undefined)
  }
}

/** One change on to every window: a conversation's, or a team Board's (#5413). */
function relay(teamId: string, event: string | undefined, data: string) {
  const change = JSON.parse(data) as {
    sessionId?: unknown
    boardId?: unknown
    folderId?: unknown
    groupPhotoChanged?: unknown
  }

  if (event === 'event: board-folder-change') {
    if (typeof change.folderId === 'string')
      broadcast('teamBoards:changed', { teamId } satisfies TeamBoardChange)
  } else if (event === 'event: board-change') {
    if (typeof change.boardId === 'string')
      broadcast('teamBoards:changed', {
        teamId,
        boardId: change.boardId,
      } satisfies TeamBoardChange)
  } else if (typeof change.sessionId === 'string')
    broadcast('agent:changes', {
      teamId,
      sessionId: change.sessionId,
      ...(change.groupPhotoChanged === true && { groupPhotoChanged: true }),
    } satisfies AgentChange)
}

async function listen(teamId: string, signal: AbortSignal, opened: () => void) {
  const account = await agentAccount()
  const silent = new AbortController()
  let timer = setTimeout(() => silent.abort(), SILENT_MS)
  const res = await fetch(`${account.api}/teams/${encodeURIComponent(teamId)}/agent-changes`, {
    headers: {
      authorization: `Bearer ${account.token}`,
      accept: 'text/event-stream',
      'accept-encoding': 'identity',
      [CLIENT_VERSION_HEADER]: CLIENT_VERSION_VALUE,
    },
    signal: AbortSignal.any([signal, account.signal, silent.signal]),
  })

  try {
    if (res.status === 404) return 'unsupported'
    if (res.status === 403) return 'refused'
    if (!res.ok || !res.body) return 'failed'
    opened()
    up.add(teamId)
    // Whatever changed while not listening.
    broadcast('agent:changes', { teamId, sessionId: null, connected: true } satisfies AgentChange)
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''

    for (;;) {
      const { done, value } = await reader.read()

      if (done) return 'ended'
      clearTimeout(timer)
      timer = setTimeout(() => silent.abort(), SILENT_MS)
      buffer += value
      for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
        const lines = buffer.slice(0, end).split('\n')
        const data = lines.find((line) => line.startsWith('data: '))

        buffer = buffer.slice(end + 2)
        if (!data) continue
        relay(
          teamId,
          lines.find((line) => line.startsWith('event: ')),
          data.slice(6),
        )
      }
    }
  } finally {
    clearTimeout(timer)
  }
}
