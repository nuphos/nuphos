import net from 'node:net'

import { describe, expect, test } from 'bun:test'
import Redis from 'ioredis'

import { callerFrame, trackRedisOp, withRedisLogContext } from './redis-op-log'

/** A Redis that answers the handshake and never replies to anything else. */
async function stalledRedis(): Promise<{ port: number; close: () => void }> {
  const server = net.createServer((socket) => {
    socket.on('error', () => {})
    socket.on('data', (data) => {
      for (const raw of data.toString().split(/(?=\*\d+\r\n)/)) {
        if (raw.toLowerCase().includes('\r\nclient\r\n')) socket.write('+OK\r\n')
      }
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  return { port: (server.address() as net.AddressInfo).port, close: () => server.close() }
}

describe('redis op log', () => {
  test("names the turn's session and route when an op fails inside one", () => {
    const client = { status: 'ready', commandQueue: { length: 0, peekAt: () => undefined } }
    const inside = withRedisLogContext({ session_id: 's-1', route: 'agent.resource' }, () =>
      trackRedisOp(client as never).fields(),
    )
    const outside = trackRedisOp(client as never).fields()

    expect(inside).toMatchObject({ session_id: 's-1', route: 'agent.resource' })
    expect(outside).not.toHaveProperty('session_id')
  })

  test('names the stalled commands without their keys or values', async () => {
    const server = await stalledRedis()
    const client = new Redis(server.port, '127.0.0.1', {
      lazyConnect: true,
      enableReadyCheck: false,
      // The stub only answers the RESP2 handshake, which getRedis() also uses.
      protocol: 2,
    })

    try {
      await client.connect()
      void client.get('earlier-key').catch(() => {})
      const tracked = trackRedisOp(client)

      void client
        .multi()
        .set('secret-key', 'secret-value')
        .set('other-key', 'other-value')
        .exec()
        .catch(() => {})
      tracked.sent()
      await new Promise((resolve) => setTimeout(resolve, 20))

      const fields = tracked.fields()

      expect(fields).toMatchObject({
        role: 'client',
        command: 'multi,set,exec',
        status: 'ready',
        in_flight: 5,
        head_command: 'get',
      })
      expect(fields.elapsed_ms).toBeGreaterThanOrEqual(15)
      expect(fields.caller).toContain('redis-op-log.test.ts:')
      expect(JSON.stringify(fields)).not.toMatch(/secret|other-|earlier-key/)
    } finally {
      client.disconnect()
      server.close()
    }
  })

  test('describes a large slow reply by its size only, and leaves the others alone', async () => {
    const client = { status: 'ready', commandQueue: { length: 0, peekAt: () => undefined } }
    const tracked = trackRedisOp(client as never)

    const large = 'a'.repeat(70_000)

    expect(tracked.slowReply(large)).toBeUndefined()
    await new Promise((resolve) => setTimeout(resolve, 260))

    expect(tracked.slowReply('small')).toBeUndefined()

    const fields = tracked.slowReply([large, null, 'é', Buffer.from('de'), 7])

    expect(fields).toMatchObject({ role: 'client', reply_bytes: 70_004 })
    expect(fields!.elapsed_ms).toBeGreaterThanOrEqual(250)
    expect(JSON.stringify(fields)).not.toContain('aaaa')
  })

  test('caller skips the wrapper frames and trims paths and columns', () => {
    const stack = [
      'Error',
      '    at trackRedisOp (/app/src/lib/redis-op-log.ts:34:19)',
      '    at withRedis (/app/src/lib/redis.ts:150:19)',
      '    at claimOwnership (/app/src/lib/agent/run-store/ownership.ts:120:10)',
      '    at /app/src/index.ts:1:1',
    ].join('\n')

    expect(callerFrame(stack)).toBe('claimOwnership (lib/agent/run-store/ownership.ts:120)')
    expect(callerFrame('Error\n    at /app/src/index.ts:7:3')).toBe('index.ts:7')
    expect(callerFrame(undefined)).toBeUndefined()
  })
})
