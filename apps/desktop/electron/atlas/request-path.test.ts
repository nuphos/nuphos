import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, mock, test } from 'node:test'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'request-path-'))

process.env.NUPHOS_CLI_CONFIG = path.join(dir, 'cli.yaml')
process.env.NUPHOS_API_URL = 'https://a.example.test'

mock.module('../analytics.ts', { namedExports: { captureMain: () => undefined } })
mock.module('../client-version.ts', {
  namedExports: { CLIENT_VERSION_HEADER: 'x-test', CLIENT_VERSION_VALUE: 'test' },
})
mock.module('../main/i18n.ts', { namedExports: { mainLanguage: () => 'en' } })

const { authSession } = await import('../auth-session.ts')
const { call, callMultipart, callText, fetchWithRetry } = await import('./client.ts')
const { isSafeRequestRoute, isValidPathId } = await import('./request-path.ts')
const { teamBoardItemDelete, teamBoardItemUpdate } = await import('./team-boards.ts')
const { archGetDiagram, dashboardsGet, designsGet } = await import('./team-extras.ts')
const { callJson } = await import('../agent/http.ts')
const { getPlan } = await import('../agent/plans.ts')

const fetched: string[] = []

function requestUrl(input: string | URL | Request): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()

  return input.url
}

mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
  fetched.push(requestUrl(input))

  return Response.json({ ok: true })
})
after(() => fs.rmSync(dir, { recursive: true, force: true }))

const account = {
  epoch: 0,
  api: 'https://a.example.test',
  token: 'tok',
  userId: 'u1',
  signal: new AbortController().signal,
}

test('atlas and agent HTTP helpers refuse unsafe routes before calling fetch', async () => {
  authSession.set('tok-1', 'u1')
  fetched.length = 0

  const badRoutes = [
    '/teams/t1/boards/b1/items/..',
    '/teams/t1/boards/b1/items/.',
    '/teams/t1/dashboards/../../other',
    '/teams/t1/%2e%2e/other',
    '/teams/t1/%2E%2E',
    '/teams/t1/a%2Fb',
    '/teams/t1/a%5cb',
    '/teams/t1/a\\b',
    '/teams/t1/a#frag',
    '//other.example/x',
    'https://other.example/x',
    '',
  ]

  for (const route of badRoutes) {
    await assert.rejects(call('GET', route, undefined, { retry: false }), route)
    await assert.rejects(callText('GET', route), route)
    await assert.rejects(
      callMultipart(route, {}, { filename: 'a.txt', bytes: new Uint8Array([1]) }),
      route,
    )
    await assert.rejects(fetchWithRetry(account, route, { method: 'GET' }), route)
    await assert.rejects(callJson('GET', route), route)
  }

  assert.equal(fetched.length, 0)

  await call(
    'GET',
    '/teams/t1/aws-accounts/a1/s3-buckets/b1/objects/download?key=dir%2Ffile.txt',
    undefined,
    { retry: false },
  )
  await callJson('GET', '/agent/conversations/s1/messages/m1/reactions/%F0%9F%91%8D?teamId=t1')
  assert.equal(fetched.length, 2)
})

test('team boards, team extras, and plans reject invalid path ids before fetch', async () => {
  authSession.set('tok-1', 'u1')
  fetched.length = 0

  for (const bad of ['..', '.', '../other', '../../other', 'a\\b', '%2e%2e', 'a?x=1', 'a#x', '']) {
    await assert.rejects(teamBoardItemDelete('t1', 'b1', bad, 1), `delete(${bad})`)
    await assert.rejects(teamBoardItemUpdate('t1', 'b1', bad, 1, {}), `update(${bad})`)
    await assert.rejects(dashboardsGet('t1', bad), `dashboardsGet(${bad})`)
    await assert.rejects(designsGet('t1', bad), `designsGet(${bad})`)
    await assert.rejects(archGetDiagram('t1', bad), `archGetDiagram(${bad})`)
    await assert.rejects(getPlan(bad, 't1'), `getPlan(${bad})`)
  }
  assert.equal(fetched.length, 0)

  await dashboardsGet('t1', 'dash_1-a')
  await designsGet('t1', 'des_1-a')
  await archGetDiagram('t1', 'diag_1-a')
  await getPlan('plan_1-a', 't1')
  await teamBoardItemUpdate('t1', 'b1', 'item_1-a', 1, { ok: true })
  assert.equal(fetched.length, 5)
})

test('request-path predicates validate ids and routes directly', () => {
  for (const good of ['a', 'team_1-A', '64f0c1_a-9', 'a'.repeat(128)]) {
    assert.equal(isValidPathId(good), true, good)
  }
  for (const bad of [
    '',
    '.',
    '..',
    'a/b',
    'a\\b',
    '%2e%2e',
    'a b',
    'a?x=1',
    'a#x',
    'a'.repeat(129),
  ]) {
    assert.equal(isValidPathId(bad), false, bad)
  }
  for (const good of [
    '/teams/t1/boards/b1/items/i-1',
    '/agent/chat',
    '/a/b.c/d',
    '/teams/t1/objects/download?key=dir%2Ffile.txt',
  ]) {
    assert.equal(isSafeRequestRoute(good), true, good)
  }
  for (const bad of [
    '/teams/t1/boards/b1/items/..',
    '/teams/t1/%2e%2e/x',
    '/teams/t1/%2E%2E',
    '/a/./b',
    '/a\\b',
    '/a/b#x',
    '/a%2Fb',
    '/a%5cb',
    '//other.example/x',
    'teams/t1',
    '',
  ]) {
    assert.equal(isSafeRequestRoute(bad), false, bad)
  }
})
