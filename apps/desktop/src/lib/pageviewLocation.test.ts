import assert from 'node:assert/strict'
import { test } from 'node:test'

import { emptyNavigation, pageLocationForNavigation } from './appRoutes.ts'
import { pageviewLocation } from './pageviewLocation.ts'

const TEAM = { kind: 'team', teamId: 'team1' } as const

test('a file opened on the Files page is reported as the Files page, without its path', () => {
  const location = pageLocationForNavigation(
    emptyNavigation(TEAM, 'team.files', { filter: '/workspace/notes/payroll 2026.md' }),
  )

  assert.ok(location.href.includes('payroll'), 'the in-app address carries the path')
  assert.deepEqual(pageviewLocation(location), {
    pathname: '/teams/team1/files',
    href: '/teams/team1/files',
  })
})

test('a page open in the built-in browser is reported without its address', () => {
  const location = pageLocationForNavigation(
    emptyNavigation(TEAM, 'team.browser', {
      browserUrl: 'https://example.com/search?q=private+words&token=abc#top',
    }),
  )
  const reported = JSON.stringify(pageviewLocation(location))

  assert.deepEqual(pageviewLocation(location), {
    pathname: '/teams/team1/browser',
    href: '/teams/team1/browser',
  })
  for (const part of ['example.com', 'private', 'token', 'top']) {
    assert.ok(!reported.includes(part), reported)
  }
})

test('parameters that only pick a view of the page are kept', () => {
  assert.deepEqual(
    pageviewLocation({
      pathname: '/teams/team1/agent/sess-1',
      href: '/teams/team1/agent/sess-1?artifact=art-1&version=3&q=secret#frag',
    }),
    {
      pathname: '/teams/team1/agent/sess-1',
      href: '/teams/team1/agent/sess-1?artifact=art-1&version=3',
    },
  )
  assert.deepEqual(
    pageviewLocation({ pathname: '/x', href: '/x?add-modal-opened=1&path=%2Fetc' }).href,
    '/x?add-modal-opened=1',
  )
})

test('a page without a query string is reported as it is', () => {
  const location = {
    pathname: '/teams/team1/inbox',
    href: 'https://app.example.test/teams/team1/inbox',
  }

  assert.deepEqual(pageviewLocation(location), location)
})
