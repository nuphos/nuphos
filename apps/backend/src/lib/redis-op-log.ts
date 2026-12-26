import { AsyncLocalStorage } from 'node:async_hooks'

import type Redis from 'ioredis'

// Context for the `redis.operation.failed` line, so a burst of timeouts says
// which commands stalled, who sent them and what the connection was doing.
// Command names only: arguments carry keys and values and are never read.

type RedisQueueView = Pick<Redis, 'commandQueue' | 'status'>

const WRAPPER_FRAME = /\/lib\/redis(?:-op-log)?\.ts:/
const turn = new AsyncLocalStorage<{ session_id: string; route: string }>()

/** The session and route a failed op was for, named on its line, for any op `fn` starts. */
export function withRedisLogContext<T>(
  context: { session_id: string; route: string },
  fn: () => T,
) {
  return turn.run(context, fn)
}
const MAX_COMMANDS = 5
// Half the op timeout: a reply this late is near a failure, or came after one.
const SLOW_MS = 250
// A stall makes every op slow; only replies big enough to have caused one are named.
const LARGE_REPLY_BYTES = 64 * 1024

/** Size of a reply's strings and buffers; none of their content is kept. */
function replyBytes(reply: unknown): number {
  if (typeof reply === 'string') return Buffer.byteLength(reply)
  if (reply instanceof Uint8Array) return reply.byteLength
  if (!reply || typeof reply !== 'object') return 0

  return Object.values(reply).reduce<number>((bytes, item) => bytes + replyBytes(item), 0)
}

/** First stack frame outside the Redis wrapper, as `fn (path:line)` relative to src/. */
export function callerFrame(stack: string | undefined): string | undefined {
  const frame = stack
    ?.split('\n')
    .slice(1)
    .map((line) => line.trim().replace(/^at /, ''))
    .find((line) => line && !WRAPPER_FRAME.test(line))

  if (!frame) return undefined
  const src = frame.indexOf('/src/')
  const relative =
    src < 0 ? frame : frame.slice(0, frame.lastIndexOf('(', src) + 1) + frame.slice(src + 5)

  return relative.replace(/:\d+(\)?)$/, '$1')
}

function commandName(client: RedisQueueView, index: number): string | undefined {
  return client.commandQueue.peekAt(index)?.command.name
}

/** Logging must never turn a swallowed Redis failure into a throw. */
function safely<T>(read: () => T): T | undefined {
  try {
    return read()
  } catch {
    return undefined
  }
}

/**
 * Call before an op writes its commands; `sent()` right after the op returns
 * picks up the commands it wrote synchronously, `fields()` describes the
 * failure, `slowReply()` a large reply that was slow to arrive, also one that
 * arrives after the op timed out. Commands written after an await, or while the client is offline,
 * are not seen and leave `command` unset. Nothing here throws.
 */
export function trackRedisOp(client: RedisQueueView) {
  const caller = safely(() => callerFrame(new Error('redis op caller').stack))
  const context = turn.getStore()
  const start = performance.now()
  const queued = safely(() => client.commandQueue.length)
  let command: string | undefined

  return {
    slowReply(reply: unknown) {
      const elapsed = performance.now() - start

      if (elapsed < SLOW_MS) return undefined

      return safely(() => {
        const bytes = replyBytes(reply)

        if (bytes < LARGE_REPLY_BYTES) return undefined

        return {
          role: 'client',
          caller,
          command,
          elapsed_ms: Math.round(elapsed),
          reply_bytes: bytes,
          ...context,
        }
      })
    },
    sent(): void {
      command = safely(() => {
        if (queued === undefined) return undefined
        const names = new Set<string>()

        for (let i = queued; i < client.commandQueue.length && names.size < MAX_COMMANDS; i += 1) {
          const name = commandName(client, i)

          if (name) names.add(name)
        }

        return names.size > 0 ? [...names].join(',') : undefined
      })
    },
    fields() {
      return {
        role: 'client',
        caller,
        command,
        elapsed_ms: Math.round(performance.now() - start),
        status: safely(() => client.status),
        in_flight: safely(() => client.commandQueue.length),
        head_command: safely(() => commandName(client, 0)),
        ...context,
      }
    },
  }
}
