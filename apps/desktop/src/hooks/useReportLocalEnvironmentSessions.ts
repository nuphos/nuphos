import { useEffect, useMemo, useRef } from 'react'

import { api } from '../api'
import { localEnvironmentSessions } from '../lib/localEnvironmentSessions'

import { useLocalRuntimeState } from './useLocalRuntimeState'

import type { AgentConversation } from '../api'

/** Tells this computer which open conversations have their project folder here,
 *  so it can notice the servers and apps those folders are running. */
export function useReportLocalEnvironmentSessions(
  teamId: string,
  rows: readonly AgentConversation[] | undefined,
): void {
  const local = useLocalRuntimeState()
  const userId = local?.userId
  const deviceId = local?.deviceId
  const sessions = useMemo(() => {
    if (!userId || !deviceId || !rows) return undefined

    return localEnvironmentSessions(rows, userId, deviceId)
  }, [deviceId, rows, userId])
  const sent = useRef<string | undefined>(undefined)

  useEffect(() => {
    if (!teamId) return

    return () => {
      sent.current = undefined
      void api.localRuntimeSetEnvironmentSessions(teamId, [])
    }
  }, [teamId])

  useEffect(() => {
    if (!teamId) return
    if (!sessions) {
      if (sent.current === undefined) return
      sent.current = undefined
      void api.localRuntimeSetEnvironmentSessions(teamId, [])

      return
    }
    const key = JSON.stringify(sessions)

    if (sent.current === key) return
    sent.current = key
    void api.localRuntimeSetEnvironmentSessions(teamId, sessions)
  }, [sessions, teamId])
}
