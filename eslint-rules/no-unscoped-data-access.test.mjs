import { RuleTester } from 'eslint'
import tseslint from 'typescript-eslint'

import { typedFile, typedSettings } from './fixtures/typed.js'
import rule from './no-unscoped-data-access.js'

const ruleTester = new RuleTester({ languageOptions: { parser: tseslint.parser } })
const typedRuleTester = new RuleTester(typedSettings)

const filename = '/repo/apps/backend/src/routes/teams/members.ts'
const at = (code) => ({ code, filename })
const rawImport = (code, source) => ({
  ...at(code),
  errors: [{ messageId: 'rawImport', data: { source } }],
})

ruleTester.run('raw data imports', rule, {
  valid: [
    at(`import { listMembers } from '@/lib/teams/members'`),
    at(`import { storeFile } from '@/lib/files/storefront'`),
    at(`import { runs } from '@/lib/agent/run-store'`),
    at(`import { helper } from './store'`),
    at(`import db from 'db'`),
    // Types carry no access.
    at(`import type { Db } from '@/lib/db'`),
    at(`import { type Row, type Key } from '@/lib/discord/store'`),
    at(`export type { Row } from '@/lib/discord/store'`),
  ],
  invalid: [
    rawImport(`import { db } from '@/lib/db'`, '@/lib/db'),
    rawImport(`import { db } from '@/lib/db.js'`, '@/lib/db.js'),
    rawImport(`import '@/lib/db'`, '@/lib/db'),
    rawImport(`import { type Row, rows } from '@/lib/discord/store'`, '@/lib/discord/store'),
    rawImport(`import { d } from '@/lib/agent/devices/store'`, '@/lib/agent/devices/store'),
    rawImport(
      `import { d } from '@/lib/agent/memory/store/write'`,
      '@/lib/agent/memory/store/write',
    ),
    rawImport(`import { db } from '../../lib/db'`, '../../lib/db'),
    rawImport(`export { rows } from '@/lib/discord/store'`, '@/lib/discord/store'),
    rawImport(`export * from '@/lib/discord/store'`, '@/lib/discord/store'),
    rawImport(`const load = () => import('@/lib/db')`, '@/lib/db'),
  ],
})

const VERIFIED = `import type { Context } from 'hono'
type VerifiedTeamId = string & { __brand: 'VerifiedTeamId' }
type C = Context<{ Variables: { teamId: VerifiedTeamId } }>
`
const UNCHECKED = `import type { Context } from 'hono'\ntype C = Context<{ Variables: { userId: string } }>\n`
const typed = (code) => ({ code, filename: typedFile })
const teamParam = (code) => ({ ...typed(code), errors: [{ messageId: 'teamParam' }] })

typedRuleTester.run('team id from the path', rule, {
  valid: [
    typed(`${VERIFIED}export const a = (c: C) => c.var.teamId`),
    typed(`${VERIFIED}export const a = (c: C) => c.req.param('runId')`),
    typed(
      `${VERIFIED}export const a = (c: C) => { const { runId } = c.req.param(); return runId }`,
    ),
    // No checked team here, so there is nothing to read instead.
    typed(`${UNCHECKED}export const a = (c: C) => c.req.param('teamId')`),
    typed(`export const a = (c: { req: { param(n: string): string } }) => c.req.param('teamId')`),
  ],
  invalid: [
    teamParam(`${VERIFIED}export const a = (c: C) => c.req.param('teamId')`),
    teamParam(`${VERIFIED}export const a = (c: C) => c.req.param().teamId`),
    teamParam(
      `${VERIFIED}export const a = (c: C) => { const { teamId: t } = c.req.param(); return t }`,
    ),
  ],
})

const accessor = (code, ...names) => ({
  ...typed(code),
  errors: names.map((name) => ({ messageId: 'accessor', data: { name, source: '@/models' } })),
})

typedRuleTester.run('collection accessors', rule, {
  valid: [
    // What the models also export: types, constants and helpers that return no collection.
    typed(`import { TEAM_KINDS, emptyTeam, setupIndexes } from '@/models'`),
    typed(`import type { Team, teams } from '@/models'`),
    typed(`import { type Team, type teams, emptyTeam } from '@/models'`),
    typed(`export { emptyTeam } from '@/models'`),
    typed(`import { teams } from '@/lib/teams'`),
  ],
  invalid: [
    accessor(`import { teams } from '@/models'`, 'teams'),
    accessor(`import { type Team, emptyTeam, teams as t } from '@/models'`, 'teams'),
    // An inferred return type, a promise, and the collection itself.
    accessor(
      `import { boards, openTeams, teamRows } from '@/models'`,
      'boards',
      'openTeams',
      'teamRows',
    ),
    accessor(`export { teams } from '@/models'`, 'teams'),
    // The whole module.
    accessor(`import * as models from '@/models'`, 'teams', 'boards', 'openTeams', 'teamRows'),
    accessor(`export * from '@/models'`, 'teams', 'boards', 'openTeams', 'teamRows'),
    accessor(
      `export const m = () => import('@/models')`,
      'teams',
      'boards',
      'openTeams',
      'teamRows',
    ),
    {
      ...typed(`import { teams } from '../models'`),
      errors: [{ messageId: 'accessor', data: { name: 'teams', source: '../models' } }],
    },
  ],
})

const listed = [{ baseline: ['src/routes/file.ts'] }]

typedRuleTester.run('listed files', rule, {
  valid: [{ ...typed(`import { teams } from '@/models'`), options: listed }],
  invalid: [
    {
      ...typed(`import { emptyTeam } from '@/models'`),
      options: listed,
      errors: [{ messageId: 'clean' }],
    },
  ],
})

console.log('no-unscoped-data-access: ok')
