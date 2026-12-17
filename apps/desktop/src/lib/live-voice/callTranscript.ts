/**
 * Separates pre-call history from messages added during an active live voice call.
 * Call-period messages stay hidden until the call ends, while earlier pages loaded
 * before the baseline and any message matched by `keepVisible` (such as an unresolved
 * tool approval in a Task) remain visible.
 */
export function partitionCallMessages<T extends { id: string }>(
  messages: T[],
  baselineIds: ReadonlySet<string> | undefined,
  callActive: boolean,
  keepVisible?: (message: T) => boolean,
): { visible: T[]; deferredCount: number } {
  if (!callActive || baselineIds === undefined) return { visible: messages, deferredCount: 0 }
  let splitIndex = 0

  if (baselineIds.size > 0) {
    let lastBaselineIndex = -1

    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (baselineIds.has(messages[i].id)) {
        lastBaselineIndex = i
        break
      }
    }
    splitIndex = lastBaselineIndex + 1
  }
  const tail = messages.slice(splitIndex)

  if (tail.length === 0) return { visible: messages, deferredCount: 0 }
  const keptTail = keepVisible ? tail.filter(keepVisible) : []
  const deferredCount = tail.length - keptTail.length

  if (deferredCount === 0) return { visible: messages, deferredCount: 0 }

  return { visible: [...messages.slice(0, splitIndex), ...keptTail], deferredCount }
}
