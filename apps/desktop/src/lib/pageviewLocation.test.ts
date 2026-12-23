import assert from 'node:assert/strict'
import { test } from 'node:test'

import { pageviewLocation } from './pageviewLocation.ts'

test('a file path in the query string is not reported', () => {
  const files = '/teams/team1/files?path=%2Fworkspace%2Fnotes%2Fpayroll.md'

  assert.deepEqual(pageviewLocation({ pathname: files, href: files }), {
    pathname: '/teams/team1/files',
    href: '/teams/team1/files',
  })
})

test('a visited address and any other parameter or fragment are not reported', () => {
  assert.deepEqual(
    pageviewLocation({
      pathname: '/teams/team1/agent/:param',
      href: '/teams/team1/browser?url=https%3A%2F%2Fexample.com%2F%3Fq%3Dprivate&artifact=a1#top',
    }),
    { pathname: '/teams/team1/agent/:param', href: '/teams/team1/browser' },
  )
})

test('a page without a query string is reported as it is', () => {
  const location = {
    pathname: '/teams/team1/inbox',
    href: 'https://app.example.test/teams/team1/inbox',
  }

  assert.deepEqual(pageviewLocation(location), location)
})
