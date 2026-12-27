import { useSyncExternalStore } from 'react'

// What running commands have printed so far, by tool call. The chat's messages receive it from
// the run stream; this carries it to views outside the chat, such as Background tasks.
let snapshot: ReadonlyMap<string, string> = new Map()
const listeners = new Set<() => void>()

type Message = {
  parts: readonly { type: string; toolCallId?: string; liveOutput?: { stdout: string } }[]
}

export function publishLiveOutput(messages: readonly Message[]) {
  const printed = new Map<string, string>()

  for (const message of messages) {
    for (const part of message.parts) {
      const { toolCallId, liveOutput } = part

      if (toolCallId && liveOutput?.stdout)
        printed.set(toolCallId, (printed.get(toolCallId) ?? '') + liveOutput.stdout)
    }
  }
  if ([...printed].every(([id, text]) => snapshot.get(id) === text)) return
  snapshot = new Map([...snapshot, ...printed])
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export const getLiveOutput = () => snapshot

export function useLiveOutput(): ReadonlyMap<string, string> {
  return useSyncExternalStore(subscribe, getLiveOutput, getLiveOutput)
}
