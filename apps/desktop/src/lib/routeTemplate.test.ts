import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  emptyNavigation,
  githubInstallationFromId,
  githubRepositoryFromPath,
  pageLocationForNavigation,
  routeTemplate,
} from './appRoutes.ts'

import type { NavigationSnapshot } from './appRoutes.ts'

const TEAM = { kind: 'team', teamId: 'team1' } as const
const AWS = { kind: 'aws-account', teamId: 'team1', accountId: '682033483399' } as const
const CLOUDFLARE = { kind: 'cloudflare-account', teamId: 'team1', accountId: 'cf-1' } as const
const template = (nav: NavigationSnapshot) =>
  routeTemplate(() => pageLocationForNavigation(nav)).href

const cases: { nav: NavigationSnapshot; route: string; hidden: string[] }[] = [
  {
    nav: emptyNavigation(AWS, 'aws.s3', {
      s3Detail: { bucket: 'payroll-bucket', region: '', prefix: 'exports/2026/q3/' },
    }),
    route: '/teams/:param/infra/aws/:param/s3-buckets/:param/:param',
    hidden: ['payroll', 'exports', '2026', '682033483399'],
  },
  {
    nav: emptyNavigation(CLOUDFLARE, 'cloudflare.r2', {
      cloudflareDetail: { kind: 'r2', name: 'media-bucket', prefix: 'clients/acme/' },
    }),
    route: '/teams/:param/infra/cloudflare/:param/r2/:param/:param',
    hidden: ['media', 'clients', 'acme', 'cf-1'],
  },
  {
    nav: emptyNavigation(TEAM, 'team.repository', {
      githubNav: {
        view: 'pull',
        installation: githubInstallationFromId('123', 'acme'),
        repo: githubRepositoryFromPath('acme', 'secret-project'),
        prNumber: 42,
        prTitle: 'Pull request',
        prState: 'open',
      },
    }),
    route: '/teams/:param/repository/installations/:param/repos/:param/:param/pull-requests/:param',
    hidden: ['acme', 'secret-project', '42', 'open'],
  },
  {
    nav: emptyNavigation(TEAM, 'team.files', { filter: '/workspace/notes/payroll.md' }),
    route: '/teams/:param/files',
    hidden: ['payroll', 'workspace'],
  },
  {
    nav: emptyNavigation(TEAM, 'team.browser', {
      browserUrl: 'https://example.com/search?q=private#top',
    }),
    route: '/teams/:param/browser',
    hidden: ['example.com', 'private'],
  },
  {
    nav: emptyNavigation(TEAM, 'team.plans', { filter: '#17' }),
    route: '/teams/:param/plans/:param',
    hidden: ['17'],
  },
]

for (const { nav, route, hidden } of cases) {
  test(`${nav.active} is reported as its route ${route}`, () => {
    const address = pageLocationForNavigation(nav).href

    // The address itself carries every value, so the check below means something.
    for (const part of hidden) assert.ok(address.includes(part), address)
    assert.equal(template(nav), route)
    for (const part of [...hidden, 'team1']) assert.ok(!template(nav).includes(part), part)
  })
}

test('locations built after a template, or after one that failed, keep their values', () => {
  const nav = emptyNavigation(AWS, 'aws.s3', {
    s3Detail: { bucket: 'logs', region: '', prefix: 'a b/2026/' },
  })

  template(nav)
  assert.throws(() =>
    routeTemplate(() => {
      throw new Error('boom')
    }),
  )
  assert.equal(
    pageLocationForNavigation(nav).href,
    '/teams/team1/infra/aws/682033483399/s3-buckets/logs/a%20b/2026',
  )
})
