import assert from 'node:assert/strict'
import { test } from 'node:test'

import { withRenamedPage } from '../../app/workspacePersistence.ts'
import { emptyNavigation, navigationFromAppPath } from '../../lib/appRoutes.ts'

import {
  filterSettingsNavGroups,
  settingsLanding,
  settingsLinkTarget,
  settingsNavGroups,
  settingsSectionForPage,
  MY_PREFERENCES_DEFAULT_SECTION,
  PERSONAL_INSTRUCTIONS_SECTION,
} from './settingsNav.ts'

const team = { kind: 'team', teamId: 'aaaaaaaaaaaaaaaaaaaaaaaa' } as const

test('Computers, Skills and Memories open their Team Settings sections', () => {
  const keys = new Set(
    settingsNavGroups('team').flatMap((group) => group.items.map((item) => item.key)),
  )

  for (const [page, section] of [
    ['team.agents', 'workspace.computers'],
    ['team.agent-skills', 'workspace.skills'],
    ['team.agent-memories', 'workspace.memories'],
  ]) {
    assert.equal(settingsSectionForPage(page), section)
    assert.ok(keys.has(section))
  }
  assert.equal(settingsSectionForPage('team.inbox'), undefined)
})

test('Team Settings has no MCP servers section; Connectors manages them', () => {
  const keys = settingsNavGroups('team').flatMap((group) => group.items.map((item) => item.key))

  assert.ok(!keys.includes('workspace.mcpServers'))
})

test('a tab saved on a page that moved into Settings reopens as Inbox', () => {
  assert.equal(withRenamedPage(emptyNavigation(team, 'team.triggers')).active, 'team.inbox')
  assert.equal(withRenamedPage(emptyNavigation(team, 'team.plans')).active, 'team.plans')
})

test("a Settings link opens the link's team, not the one on screen", () => {
  const teamB = 'bbbbbbbbbbbbbbbbbbbbbbbb'
  const link = emptyNavigation({ kind: 'team', teamId: teamB }, 'team.agent-skills', {
    filter: 'deploy',
  })

  assert.deepEqual(settingsLinkTarget(link, [team.teamId, teamB]), {
    section: 'workspace.skills',
    filter: 'deploy',
    teamId: teamB,
  })
  // A team the viewer is not in opens nothing rather than the current team's Settings.
  assert.equal(settingsLinkTarget(link, [team.teamId]), null)
  assert.equal(settingsLinkTarget(emptyNavigation(team, 'team.plans'), [team.teamId]), undefined)
})

test("a team's billing link opens its Billing settings", () => {
  const link = navigationFromAppPath(`/teams/${team.teamId}/settings/billing`)

  assert.ok(link)
  assert.deepEqual(settingsLinkTarget(link, [team.teamId]), {
    section: 'workspace.billing',
    filter: undefined,
    teamId: team.teamId,
  })
})

test('Triggers are managed in conversations, not Team Settings', () => {
  assert.equal(settingsSectionForPage('team.triggers'), undefined)
  assert.equal(settingsSectionForPage('team.schedule'), undefined)
  assert.ok(
    !settingsNavGroups('team')
      .flatMap((group) => group.items)
      .some((item) => item.key === 'workspace.triggers'),
  )
})

test('searching for what the Privacy switch turns off finds Privacy', () => {
  const groups = settingsNavGroups('user')
  const keys = (query: string) =>
    filterSettingsNavGroups(groups, query).flatMap((group) => group.items.map((item) => item.key))

  for (const query of ['privacy', 'Usage data', 'crash', 'analytics', 'Telemetry']) {
    assert.deepEqual(keys(query), ['device.privacy'], query)
  }
  assert.deepEqual(keys('two-factor'), ['account.mfa'])
  assert.deepEqual(keys('no such setting'), [])
})

const pointAndAskListed = (supported: boolean) =>
  settingsNavGroups('user', supported)
    .flatMap((group) => group.items)
    .some((item) => item.key === 'device.pointAndAsk')

test('Point and Ask is listed only where it runs', () => {
  assert.equal(pointAndAskListed(false), false)
  assert.equal(pointAndAskListed(true), true)
})

test('Instructions has one Settings entry; the Personal link is not a section of its own', () => {
  const keys = settingsNavGroups('team').flatMap((group) => group.items.map((item) => item.key))

  assert.equal(keys.filter((key) => key.endsWith('.instructions')).length, 1)
  assert.ok(keys.includes('workspace.instructions'))
  assert.ok(!keys.includes(PERSONAL_INSTRUCTIONS_SECTION))
  assert.equal(MY_PREFERENCES_DEFAULT_SECTION, PERSONAL_INSTRUCTIONS_SECTION)
})

test('the Personal link opens Instructions on Personal; every other section opens as itself', () => {
  assert.deepEqual(settingsLanding(PERSONAL_INSTRUCTIONS_SECTION), {
    section: 'workspace.instructions',
    instructionsScope: 'personal',
  })
  assert.deepEqual(settingsLanding('workspace.instructions'), {
    section: 'workspace.instructions',
    instructionsScope: 'team',
  })
  assert.equal(settingsLanding(undefined).section, 'workspace.general')
})
