import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.E2E_ARTIFACTS = mkdtempSync(join(tmpdir(), 'nuphos-e2e-log-'))
const { backendFailures, DESKTOP_STREAM_LEFT } = await import('./backend-log.ts')

const log = (lines: object[]) =>
  writeFileSync(
    join(process.env.E2E_ARTIFACTS ?? '', 'backend.log'),
    lines.map((line) => JSON.stringify(line)).join('\n'),
  )

// #3684: a resume that lost the race with a finished stream, which Desktop starts afresh from.
test('a stream that is no longer resumable is not a backend failure', () => {
  log([
    {
      level: 'warn',
      event: 'agent.chat.resume.redis_not_resumable',
      error_status: 409,
      error_code: 'stream_not_resumable',
    },
    { level: 'info', event: 'http.request', status: 409, error_code: 'stream_not_resumable' },
    {
      level: 'warn',
      event: 'agent.chat.client_breadcrumb',
      status: 409,
      code: 'stream_not_resumable',
      client_phase: 'fresh_start_fallback',
    },
  ])
  assert.deepEqual(backendFailures(0), [])
})

// #7402: a first request that never reached the backend leaves no conversation to resume, so the
// resume is a 404, which Desktop also starts afresh from. A 404 on any other route still counts.
test('a resume with no conversation to resume is not a backend failure', () => {
  const chat = { level: 'info', event: 'http.request', method: 'POST', path: '/agent/chat' }

  log([
    { ...chat, status: 404, error_code: 'not_found' },
    {
      level: 'warn',
      event: 'agent.chat.client_breadcrumb',
      status: 404,
      code: 'not_found',
      client_phase: 'fresh_start_fallback',
    },
  ])
  assert.deepEqual(backendFailures(0), [])
  log([{ ...chat, path: '/agent/conversations/c', status: 404, error_code: 'not_found' }])
  assert.equal(backendFailures(0).length, 1)
})

test('any other refused request still is', () => {
  log([{ level: 'info', event: 'http.request', status: 409, error_code: 'conflict' }])
  assert.equal(backendFailures(0).length, 1)
})

// #5879: a 499 the client left is excused only where a scenario expects it (the computer card's
// desktop stream), so one on any other route, such as a hang the client gave up on, still counts.
test('a request the client left is still a backend failure', () => {
  log([
    {
      level: 'info',
      event: 'http.request',
      method: 'GET',
      path: '/teams/t/agents',
      status: 499,
      error_code: 'client_closed',
    },
  ])
  assert.equal(backendFailures(0).length, 1)
})

// #5879: the withdrawn computer card scenario excuses its desktop stream's 499 only when the
// backend says the client left; any other 499 on that route still counts.
test('a desktop stream the client left is excused only as client_closed', () => {
  const desktop = {
    level: 'info',
    event: 'http.request',
    method: 'GET',
    path: '/teams/t/runtime-desktop/d/0',
  }

  log([{ ...desktop, status: 499, error_code: 'client_closed' }])
  assert.deepEqual(backendFailures(0, DESKTOP_STREAM_LEFT), [])
  log([{ ...desktop, status: 499, error_code: 'request_timeout' }])
  assert.equal(backendFailures(0, DESKTOP_STREAM_LEFT).length, 1)
})

// A scenario deletes its chat between two Bots, and Desktop loads it ahead from its stale row after.
test('a deleted Bot DM that Desktop loads ahead is not a backend failure', () => {
  const lines = ['', '/agents', '/participants'].map((tail) => ({
    level: 'info',
    event: 'http.request',
    method: 'GET',
    path: `/agent/conversations/e2e-bot-dm${tail}`,
    status: 404,
    error_code: 'not_found',
  }))

  log(lines)
  assert.deepEqual(backendFailures(0), [])
  log([{ ...lines[0], path: '/agent/conversations/another-chat' }])
  assert.equal(backendFailures(0).length, 1)
})
