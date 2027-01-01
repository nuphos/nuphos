import { describe, expect, test } from 'bun:test'

import { consentPage, mfaPage, oneClickConsentPage, redirectNotice } from './consent-pages'
import { teamChoicePage } from './team-choice-page'

describe('redirectNotice', () => {
  test('names a known client host without a warning', () => {
    const html = redirectNotice('https://claude.ai/api/mcp/auth_callback')

    expect(html).toContain('claude.ai')
    expect(html).not.toContain('Unverified')
  })

  test('flags any other host as unverified', () => {
    const html = redirectNotice('https://claude.ai.example.net/cb')

    expect(html).toContain('claude.ai.example.net')
    expect(html).toContain('Unverified app')
  })

  test('describes loopback redirects as this computer', () => {
    expect(redirectNotice('http://127.0.0.1:8123/cb')).toContain('this computer')
  })
})

describe('consent pages', () => {
  const params = {
    clientId: 'client',
    redirectUri: 'http://127.0.0.1:8123/cb',
    state: 'state',
    scope: 'mcp',
    codeChallenge: 'challenge',
    resource: 'https://api.example.com/mcp',
  }
  const opts = { clientName: 'Claude Code' }

  test.each([
    ['email sign-in', consentPage(params, opts)],
    ['two-factor', mfaPage(params, { ...opts, mfaToken: 'token' })],
    [
      'signed-in',
      oneClickConsentPage(params, { ...opts, email: 'ada@example.com', consentToken: 'token' }),
    ],
  ])('says what the %s page authorizes', (_name, html) => {
    expect(html).toContain(
      "This app can answer questions and approve actions for you, start Tasks that don't ask before acting, and turn on Full Access for existing Tasks and Bots.",
    )
  })

  test.each([
    ['email sign-in', consentPage({ ...params, scope: 'decisions' }, opts)],
    ['two-factor', mfaPage({ ...params, scope: 'decisions' }, { ...opts, mfaToken: 'token' })],
    [
      'signed-in',
      oneClickConsentPage(
        { ...params, scope: 'decisions' },
        { ...opts, email: 'ada@example.com', consentToken: 'token' },
      ),
    ],
  ])('the %s page explains the narrower decisions scope', (_name, html) => {
    expect(html).toContain('only listing sessions waiting for you with their open questions')
    expect(html).toContain('answering an open question')
    expect(html).toContain(
      'cannot start work, send general messages, stop sessions, or change credentials',
    )
    expect(html).not.toContain('start Tasks')
  })

  test('offers optional team selection and keeps requested teams selected', () => {
    const html = consentPage(
      { ...params, scope: 'decisions', teamIds: ['team-a'] },
      {
        ...opts,
        teams: [
          { id: 'team-a', name: 'Alpha' },
          { id: 'team-b', name: 'Beta & Co' },
        ],
      },
    )

    expect(html).toContain('name="team_ids" value="team-a" checked')
    expect(html).toContain('name="team_ids" value="team-b"')
    expect(html).toContain('Beta &amp; Co')
    expect(html).toContain('Leave all unchecked')
  })

  test('the sign-in-again links preserve requested team_ids and the explicit choice', () => {
    const withTeams = { ...params, teamIds: ['team-a', 'team-b'] }
    const oneClick = oneClickConsentPage(withTeams, {
      ...opts,
      email: 'ada@example.com',
      consentToken: 'token',
      explicitTeamChoice: true,
    })
    const mfa = mfaPage(withTeams, { ...opts, mfaToken: 'token', explicitTeamChoice: true })

    for (const html of [oneClick, mfa]) {
      expect(html).toContain('team_ids=team-a&amp;team_ids=team-b')
      expect(html).toContain('require_team_choice=1')
    }
  })

  test('the two-factor page carries requested team_ids as hidden fields without a picker', () => {
    const html = mfaPage(
      { ...params, teamIds: ['team-a', 'team-b'] },
      { ...opts, mfaToken: 'token' },
    )

    expect(html).toContain('type="hidden" name="team_ids" value="team-a"')
    expect(html).toContain('type="hidden" name="team_ids" value="team-b"')
    expect(html).not.toContain('type="checkbox"')
  })

  test('the email page keeps hidden team_ids and the explicit choice before teams are known', () => {
    const html = consentPage(
      { ...params, teamIds: ['team-a'] },
      { clientName: 'Claude Code', explicitTeamChoice: true },
    )

    expect(html).toContain('type="hidden" name="team_ids" value="team-a"')
    expect(html).toContain('type="hidden" name="require_team_choice" value="1"')
  })
})

describe('team selection errors and explicit choice', () => {
  const params = {
    clientId: 'client',
    redirectUri: 'http://127.0.0.1:8123/cb',
    state: 'state',
    scope: 'mcp',
    codeChallenge: 'challenge',
    resource: 'https://api.example.com/mcp',
  }
  const teams = [
    { id: 'team-a', name: 'Alpha' },
    { id: 'team-b', name: 'Beta' },
  ]

  test('the team-choice page shows a picker and its continuation token', () => {
    const html = teamChoicePage(
      { ...params, teamIds: ['team-a'] },
      { clientName: 'Claude Code', token: 'continuation', teams },
    )

    expect(html).toContain('Choose teams')
    expect(html).toContain('name="team_choice_token" value="continuation"')
    expect(html).toContain('name="team_ids" value="team-a" checked')
    expect(html).toContain('name="team_ids" value="team-b"')
  })

  test('known empty teams drop requested hidden ids while unknown teams preserve them', () => {
    const known = consentPage(
      { ...params, teamIds: ['not-mine'] },
      { clientName: 'Claude Code', teams: [] },
    )

    expect(known).not.toContain('name="team_ids"')

    const unknown = consentPage(
      { ...params, teamIds: ['requested'] },
      { clientName: 'Claude Code' },
    )

    expect(unknown).toContain('type="hidden" name="team_ids" value="requested"')
  })

  test('known empty teams still offer the explicit all-teams choice when required', () => {
    const html = consentPage(
      { ...params, teamIds: ['not-mine'] },
      { clientName: 'Claude Code', teams: [], explicitTeamChoice: true },
    )

    expect(html).not.toContain('name="team_ids"')
    expect(html).toContain('name="all_teams" value="1"')
    expect(html).toContain('type="hidden" name="require_team_choice" value="1"')
  })

  test('a team-choice error page renders checkboxes and explicit all-teams choice', () => {
    const html = teamChoicePage(
      { ...params, teamIds: ['team-a'] },
      {
        clientName: 'Claude Code',
        token: 'continuation',
        teams,
        error: 'You can only limit access to teams you belong to.',
        explicitTeamChoice: true,
      },
    )

    expect(html).toContain('teams you belong to')
    expect(html).toContain('name="team_ids" value="team-a" checked')
    expect(html).toContain('name="all_teams"')
    expect(html).toContain('name="require_team_choice" value="1"')
    expect(html).not.toContain('type="hidden" name="team_ids"')
    expect(html).not.toContain('value="not-mine"')
  })

  test('the one-click error shows its message and explicit choice', () => {
    const html = oneClickConsentPage(params, {
      clientName: 'Claude Code',
      email: 'ada@example.com',
      consentToken: 'token',
      teams,
      error: 'Choose teams',
      explicitTeamChoice: true,
    })

    expect(html).toContain('Choose teams')
    expect(html).toContain('name="all_teams"')
    expect(html).toContain('name="team_ids" value="team-a"')
  })
})
