import { errorMessage, logEvent } from '@/lib/observability'

import type { ChangeStream, ChangeStreamDocument, Document } from 'mongodb'

/** Shares a Mongo cursor across a replica's subscribers. Cursor faults stay within this source. */
export function teamChangeWatcher<Doc extends Document, Change>(
  open: () => ChangeStream<Doc>,
  eventName: string,
  route: (
    event: ChangeStreamDocument<Doc>,
    publishToTeam: (teamId: string) => ((change: Change) => void) | undefined,
  ) => void,
) {
  type Listener = (change: Change) => void
  const listeners = new Map<string, Set<Listener>>()
  let cursor: ChangeStream<Doc> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let failures = 0

  function close(stream: ChangeStream<Doc>) {
    void stream.close().catch((error: unknown) => {
      logEvent('warn', `${eventName}.close_failed`, { error: errorMessage(error) })
    })
  }

  function publishToTeam(teamId: string) {
    if (!listeners.has(teamId)) return

    return (change: Change) => {
      for (const listener of listeners.get(teamId) ?? []) listener(change)
    }
  }

  function watch() {
    if (cursor || retry || !listeners.size) return
    const stream = open()

    cursor = stream
    stream.on('change', (event) => {
      if (cursor !== stream) return
      failures = 0
      route(event, publishToTeam)
    })
    stream.on('error', (error) => {
      if (cursor !== stream) return
      cursor = undefined
      close(stream)
      if (failures === 0)
        logEvent('warn', `${eventName}.stream_failed`, { error: errorMessage(error) })
      if (!listeners.size) return
      const backoff = Math.min(60_000, 1_000 * 2 ** failures)

      failures += 1
      retry = setTimeout(() => {
        retry = undefined
        watch()
      }, backoff).unref()
    })
  }

  return (teamId: string, listener: Listener) => {
    const team = listeners.get(teamId) ?? new Set<Listener>()

    team.add(listener)
    listeners.set(teamId, team)
    watch()

    return () => {
      if (!team.delete(listener)) return
      if (!team.size) listeners.delete(teamId)
      if (listeners.size) return
      clearTimeout(retry)
      retry = undefined
      failures = 0
      if (cursor) {
        const stream = cursor

        cursor = undefined
        close(stream)
      }
    }
  }
}
