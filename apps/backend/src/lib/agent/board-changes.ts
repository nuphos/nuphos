import { errorMessage, logEvent } from '@/lib/observability'
import { boards } from '@/models/boards'

import type { Board } from '@/models/boards'
import type { ChangeStream } from 'mongodb'

type Listener = {
  change: (boardId: string) => void
  disconnect: () => void
}

const listeners = new Map<string, Set<Listener>>()
let stream: ChangeStream<Board> | undefined

function close(cursor: ChangeStream<Board>) {
  void cursor.close().catch((error: unknown) => {
    logEvent('warn', 'agent.board_changes.close_failed', { error: errorMessage(error) })
  })
}

/** One Mongo cursor per replica, multiplexed through the existing team SSE connection. */
export function onBoardChange(
  teamId: string,
  change: Listener['change'],
  disconnect: Listener['disconnect'],
) {
  const listener = { change, disconnect }
  const team = listeners.get(teamId) ?? new Set<Listener>()

  team.add(listener)
  listeners.set(teamId, team)
  if (!stream) {
    const opened = boards().watch(
      [
        { $match: { operationType: { $in: ['insert', 'update', 'replace'] } } },
        { $project: { 'fullDocument.teamId': 1, 'fullDocument._id': 1 } },
      ],
      { fullDocument: 'updateLookup' },
    )

    stream = opened
    opened.on('change', (event) => {
      if (stream !== opened || !('fullDocument' in event) || !event.fullDocument) return
      const { teamId: changedTeamId, _id } = event.fullDocument

      for (const subscriber of listeners.get(changedTeamId) ?? [])
        subscriber.change(_id.toHexString())
    })
    opened.on('error', (error) => {
      if (stream !== opened) return
      stream = undefined
      close(opened)
      logEvent('warn', 'agent.board_changes.stream_failed', { error: errorMessage(error) })
      for (const subscribers of listeners.values()) {
        for (const subscriber of subscribers) subscriber.disconnect()
      }
    })
  }

  return () => {
    team.delete(listener)
    if (!team.size) listeners.delete(teamId)
    if (!listeners.size && stream) {
      const closing = stream

      stream = undefined
      close(closing)
    }
  }
}
