import { useEffect, useMemo } from 'react'

import { callIsOpen, captureCallBaseline, useLiveCall } from '../../lib/live-voice/callStore'
import { partitionCallMessages } from '../../lib/live-voice/callTranscript'

/**
 * Defers expanding new transcript messages while a live voice call is open for `sessionId`.
 * Once the call ends, all messages return immediately without extra toggle state.
 */
export function useLiveVoiceTranscript<T extends { id: string }>(
  sessionId: string,
  messages: T[],
  ready = true,
  keepVisible?: (message: T) => boolean,
) {
  const call = useLiveCall()
  const callActive = callIsOpen(call) && call.sessionId === sessionId
  const baseline = callActive ? call.baselineMessageIds : undefined

  useEffect(() => {
    if (callActive && ready && baseline === undefined)
      captureCallBaseline(
        sessionId,
        messages.map((message) => message.id),
      )
  }, [callActive, ready, baseline, sessionId, messages])

  const partitioned = useMemo(
    () => partitionCallMessages(messages, baseline, callActive, keepVisible),
    [messages, baseline, callActive, keepVisible],
  )

  return { callActive, ...partitioned }
}
