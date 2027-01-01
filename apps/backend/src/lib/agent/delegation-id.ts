import { createHash } from 'node:crypto'

/**
 * The Task a request key starts from this conversation: one delegation, never the next unrelated
 * task. An end-to-end encrypted team's computer works it out too, to seal the prompt for that Task
 * (nuphos/nuphos#7259), so this file imports nothing else.
 */
export function delegationThreadId(sessionId: string, requestId: string): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([sessionId, requestId]))
    .digest('hex')

  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`
}
