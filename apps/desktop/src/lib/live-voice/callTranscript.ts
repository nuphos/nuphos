/**
 * Separates pre-call history from messages added during an active live voice call.
 * Call-period messages stay hidden until the call ends, while earlier pages loaded
 * before the baseline remain visible.
 */
export function partitionCallMessages<T extends { id: string }>(
  messages: T[],
  baselineIds: ReadonlySet<string> | undefined,
  callActive: boolean,
): { visible: T[]; deferredCount: number } {
  if (!callActive || baselineIds === undefined) return { visible: messages, deferredCount: 0 }
  if (baselineIds.size === 0) return { visible: [], deferredCount: messages.length }
  let lastBaselineIndex = -1

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (baselineIds.has(messages[i].id)) {
      lastBaselineIndex = i
      break
    }
  }
  if (lastBaselineIndex < 0) return { visible: [], deferredCount: messages.length }
  const deferredCount = messages.length - (lastBaselineIndex + 1)

  if (deferredCount === 0) return { visible: messages, deferredCount: 0 }

  return { visible: messages.slice(0, lastBaselineIndex + 1), deferredCount }
}
