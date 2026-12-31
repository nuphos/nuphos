import { createHmac } from 'node:crypto'

import { expect, test } from 'bun:test'

import { iceServers } from './webrtc-ice'

// Run with: cd apps/backend && bun test src/lib/claude-code-preview/webrtc-ice.test.ts

const cfg = {
  stunUrls: ['stun:stun.example.test:3478'],
  turnUrls: [
    'turn:turn.example.test:3478?transport=udp',
    'turns:turn.example.test:443?transport=tcp',
  ],
  turnSecret: 'shared-secret',
  turnTtlSeconds: 600,
}
const now = 1_700_000_000_000

test('a deployment that sets no servers offers none', () => {
  expect(iceServers('viewer', { stunUrls: [], turnUrls: [], turnTtlSeconds: 600 }, now)).toEqual([])
})

test('STUN is offered as it is and TURN with a credential that expires after the ttl', () => {
  const [stun, turn] = iceServers('viewer', cfg, now)
  const username = '1700000600:viewer'

  expect(stun).toEqual({ urls: cfg.stunUrls })
  expect(turn).toEqual({
    urls: cfg.turnUrls,
    username,
    credential: createHmac('sha1', cfg.turnSecret).update(username).digest('base64'),
  })
})

test('TURN without its secret is not offered, and each viewer gets a credential of its own', () => {
  expect(iceServers('viewer', { ...cfg, turnSecret: undefined }, now)).toEqual([
    { urls: cfg.stunUrls },
  ])
  const [, a] = iceServers('a', cfg, now)
  const [, b] = iceServers('b', cfg, now)

  expect(a?.credential).not.toBe(b?.credential)
})
