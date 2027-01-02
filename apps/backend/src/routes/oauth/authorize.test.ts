import { beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { AppError } from '@/lib/errors'
import { useDb } from '@/lib/test/doubles/db'
import { useEmailOtp } from '@/lib/test/doubles/email-otp'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useMfaChallenge } from '@/lib/test/doubles/mfa-challenge'
import { useOauthStore } from '@/lib/test/doubles/oauth-store'
import { createRouter } from '@/routes/registry/router'

import type * as dbActual from '@/lib/db'

const USER = {
  id: '507f1f77bcf86cd799439011',
  email: 'ada@example.com',
  name: 'Ada',
  username: 'ada',
  avatarURL: '',
  language: 'en-US',
  createdAt: '2020-01-01T00:00:00.000Z',
}
const CLIENT = {
  _id: 'client-1',
  clientName: 'Claude Code',
  redirectUris: ['https://client.example/cb'],
  scope: 'mcp',
  createdAt: new Date(),
}
const OTHER_CLIENT = {
  ...CLIENT,
  _id: 'client-2',
  redirectUris: ['https://other.example/cb'],
}
const TEAM_A = '64b5f1c2e4b0a1d2c3e4f5a6'
const TEAM_B = '64b5f1c2e4b0a1d2c3e4f5a7'
const SESSION_ID = '507f1f77bcf86cd799439022'
const issued: Record<string, unknown>[] = []
let teams = [{ id: TEAM_A, name: 'Alpha' }]
let signedInIdentity: { user: typeof USER; sessionId: string } | null = null
let mfaEnabled = false
const SESSION_TOKEN = 'session-token-123456'

useDb({
  db: (() => ({
    collection: (name: string) => ({
      findOne: async () =>
        name === 'users' && mfaEnabled ? { mfa: { enabledAt: new Date() } } : null,
      updateOne: async () => ({ matchedCount: 0, modifiedCount: 0 }),
    }),
  })) as unknown as typeof dbActual.db,
})
const defaultEmailOtp = {
  verifyEmailOtp: async () => USER as never,
}
const installEmailOtp = useEmailOtp(defaultEmailOtp)

useIdentity({
  getMyTeams: async () => teams as never,
  getNuphosUserForCredential: async (id: string) => (id === USER.id ? USER : null) as never,
  authenticateSession: async (token: string) =>
    (token === SESSION_TOKEN ? signedInIdentity : null) as never,
})
const defaultMfa = {
  createMfaChallenge: async () => 'mfa-token',
  verifyMfaChallenge: async () => ({
    userId: USER.id,
    viaWebsite: false,
    signedInAt: new Date(),
  }),
}
const installMfa = useMfaChallenge(defaultMfa)

useOauthStore({
  getClient: async (id) => {
    if (id === CLIENT._id) return CLIENT as never
    if (id === OTHER_CLIENT._id) return OTHER_CLIENT as never

    return null
  },
  getGrantUser: async (id) => (id === USER.id ? USER : null) as never,
  issueAuthCode: async (params) => {
    issued.push(params as unknown as Record<string, unknown>)

    return 'code-1'
  },
})

const { registerOauthAuthorizeRoutes } = await import('./authorize')
const router = createRouter('/oauth', new Hono())

registerOauthAuthorizeRoutes(router)
const app = router.mount()

const authorizeParams = (overrides: Record<string, string | string[]> = {}) => {
  const fields: Record<string, string | string[]> = {
    response_type: 'code',
    client_id: CLIENT._id,
    redirect_uri: CLIENT.redirectUris[0]!,
    state: 'state-1',
    scope: 'decisions',
    code_challenge: 'a'.repeat(43),
    code_challenge_method: 'S256',
    email: USER.email,
    code: '123456',
    ...overrides,
  }
  const body = new URLSearchParams()

  for (const [key, value] of Object.entries(fields)) {
    for (const item of Array.isArray(value) ? value : [value]) body.append(key, item)
  }

  return body
}

const authorize = (
  fields: Record<string, string | string[]> = {},
  headers: Record<string, string> = {},
) => app.request('/authorize', { method: 'POST', headers, body: authorizeParams(fields) })

const authorizeGet = (fields: Record<string, string | string[]> = {}, cookie = '') =>
  app.request(`/authorize?${authorizeParams(fields)}`, {
    headers: cookie ? { Cookie: `nuphos_token=${cookie}` } : {},
  })

const hiddenValue = (html: string, name: string) =>
  new RegExp(`name="${name}" value="([^"]+)"`).exec(html)?.[1]

/** The team-choice fields a page sends back when its form is submitted untouched. */
const resubmitted = (html: string): Record<string, string> => {
  const required = hiddenValue(html, 'require_team_choice')

  return required ? { require_team_choice: required } : {}
}

const text = async (response: Response) => response.text()

beforeEach(() => {
  issued.length = 0
  teams = [{ id: TEAM_A, name: 'Alpha' }]
  signedInIdentity = null
  mfaEnabled = false
  installMfa(defaultMfa)
})

describe('oauth authorize team scoping', () => {
  test('email code without two-factor offers a team picker, then carries the choice and scope into the code', async () => {
    const first = await authorize()

    expect(first.status).toBe(200)
    const html = await first.text()

    expect(html).toContain('Choose teams')
    expect(html).toContain(`name="team_ids" value="${TEAM_A}"`)
    expect(issued).toEqual([])
    const token = hiddenValue(html, 'team_choice_token')!

    expect(token).toBeTruthy()
    const second = await authorize({
      team_choice_token: token,
      team_ids: [TEAM_A],
      email: '',
      code: '',
    })

    expect(second.status).toBe(302)
    expect(issued).toHaveLength(1)
    expect(issued[0]).toMatchObject({ scope: 'decisions', teamIds: [TEAM_A] })
  })

  test('no selected teams leaves the grant unrestricted across the person’s teams', async () => {
    const token = hiddenValue(await text(await authorize()), 'team_choice_token')!
    const response = await authorize({ team_choice_token: token, email: '', code: '' })

    expect(response.status).toBe(302)
    expect(issued[0]).not.toHaveProperty('teamIds')
  })

  test('a wrong email code keeps requested teams and the explicit choice', async () => {
    installEmailOtp({
      verifyEmailOtp: async () => {
        throw new AppError(401, 'invalid_code', 'Incorrect or expired code')
      },
    })
    const response = await authorize({ team_ids: [TEAM_A], require_team_choice: '1' })

    expect(response.status).toBe(400)
    const html = await text(response)

    expect(html).toContain('Incorrect or expired code')
    expect(html).toContain(`type="hidden" name="team_ids" value="${TEAM_A}"`)
    expect(html).toContain('type="hidden" name="require_team_choice" value="1"')
    expect(issued).toEqual([])
  })

  test('a wrong email code keeps an explicit all-teams choice', async () => {
    teams = []
    installEmailOtp({
      verifyEmailOtp: async () => {
        throw new AppError(401, 'invalid_code', 'Incorrect or expired code')
      },
    })
    const wrong = await authorize({ require_team_choice: '1', all_teams: '1' })

    expect(wrong.status).toBe(400)
    const retry = resubmitted(await text(wrong))

    expect(issued).toEqual([])

    installEmailOtp(defaultEmailOtp)
    const done = await authorize(retry)

    expect(done.status).toBe(302)
    expect(issued).toHaveLength(1)
    expect(issued[0]).not.toHaveProperty('teamIds')
  })

  test.each(['consent_token', 'team_choice_token'])(
    'an unverifiable %s keeps an explicit all-teams choice for the next sign-in',
    async (token) => {
      teams = []
      const expired = await authorize({
        [token]: 'expired-or-invalid',
        require_team_choice: '1',
        all_teams: '1',
      })

      expect(expired.status).toBe(400)
      const retry = resubmitted(await text(expired))

      expect(issued).toEqual([])

      const done = await authorize(retry)

      expect(done.status).toBe(302)
      expect(issued[0]).not.toHaveProperty('teamIds')
    },
  )

  test('a user with no teams skips the picker', async () => {
    teams = []
    const response = await authorize()

    expect(response.status).toBe(302)
    expect(issued[0]).not.toHaveProperty('teamIds')
  })

  test('a person with no teams can finish with an explicit all-teams choice by email', async () => {
    teams = []
    const first = await authorize({ team_ids: [TEAM_A] })

    expect(first.status).toBe(400)
    const html = await text(first)

    expect(html).toContain('teams you belong to')
    expect(html).toContain('name="all_teams"')
    expect(html).toContain('type="hidden" name="require_team_choice" value="1"')
    expect(issued).toEqual([])

    const done = await authorize({ require_team_choice: '1', all_teams: '1' })

    expect(done.status).toBe(302)
    expect(issued).toHaveLength(1)
    expect(issued[0]).not.toHaveProperty('teamIds')
  })

  test('team choice continuation is bound to the client and cannot be forged or expired', async () => {
    const token = hiddenValue(await text(await authorize()), 'team_choice_token')!

    const otherClient = await authorize({
      team_choice_token: token,
      client_id: OTHER_CLIENT._id,
      redirect_uri: OTHER_CLIENT.redirectUris[0]!,
      team_ids: [TEAM_A],
      require_team_choice: '1',
      email: '',
      code: '',
    })

    expect(otherClient.status).toBe(400)
    const otherHtml = await text(otherClient)

    expect(otherHtml).toContain('could not be verified')
    expect(otherHtml).toContain(`type="hidden" name="team_ids" value="${TEAM_A}"`)
    expect(otherHtml).toContain('type="hidden" name="require_team_choice" value="1"')
    expect(issued).toEqual([])

    const forged = await authorize({
      team_choice_token: `${token.slice(0, -2)}xx`,
      team_ids: [TEAM_A],
      require_team_choice: '1',
      email: '',
      code: '',
    })

    expect(forged.status).toBe(400)
    const forgedHtml = await text(forged)

    expect(forgedHtml).toContain(`type="hidden" name="team_ids" value="${TEAM_A}"`)
    expect(forgedHtml).toContain('type="hidden" name="require_team_choice" value="1"')
    expect(issued).toEqual([])
  })

  test('the team-choice continuation preserves the approval time before the email check', async () => {
    const { signTeamChoiceToken } = await import('@/lib/oauth/team-choice-token')
    const approvedAt = new Date('2026-01-02T03:04:05.000Z')
    const token = signTeamChoiceToken({
      userId: USER.id,
      clientId: CLIENT._id,
      approvedAt,
      ttlSec: 300,
    })
    const response = await authorize({ team_choice_token: token, email: '', code: '' })

    expect(response.status).toBe(302)
    expect(issued[0]?.approvedAt).toEqual(approvedAt)
  })

  test('invalid submitted teams re-render the picker with checkboxes, not the invalid hidden ids', async () => {
    const token = hiddenValue(await text(await authorize()), 'team_choice_token')!
    const invalid = await authorize({
      team_choice_token: token,
      team_ids: [TEAM_B],
      email: '',
      code: '',
    })

    expect(invalid.status).toBe(400)
    const html = await text(invalid)

    expect(html).toContain('teams you belong to')
    expect(html).toContain(`name="team_ids" value="${TEAM_A}"`)
    expect(html).not.toContain(`name="team_ids" value="${TEAM_B}"`)
    expect(html).not.toContain('type="hidden" name="team_ids"')
    expect(issued).toEqual([])

    const retried = await authorize({
      team_choice_token: token,
      team_ids: [TEAM_A],
      email: '',
      code: '',
    })

    expect(retried.status).toBe(302)
    expect(issued[0]).toMatchObject({ teamIds: [TEAM_A] })
  })

  test('a requested team the person is not in shows an error and explicit choice on the email picker', async () => {
    const response = await authorize({ team_ids: [TEAM_B] })

    expect(response.status).toBe(400)
    const html = await text(response)

    expect(html).toContain('teams you belong to')
    expect(html).toContain(`name="team_ids" value="${TEAM_A}"`)
    expect(html).not.toContain(`value="${TEAM_B}"`)
    expect(html).toContain('name="all_teams"')
    expect(issued).toEqual([])
  })

  test('only team_ids is accepted as the requested team field', async () => {
    const canonical = await authorize({ team_ids: [TEAM_A] })

    expect(canonical.status).toBe(200)
    expect(await text(canonical)).toContain(`name="team_ids" value="${TEAM_A}" checked`)

    const camel = await authorize({ teamIds: [TEAM_A] })

    expect(camel.status).toBe(200)
    expect(await text(camel)).not.toContain(`name="team_ids" value="${TEAM_A}" checked`)
  })
})

describe('oauth authorize one-click team selection', () => {
  beforeEach(() => {
    signedInIdentity = { user: USER, sessionId: SESSION_ID }
  })

  test('the one-click page checks the requested teams when the person belongs to them', async () => {
    const response = await authorizeGet({ team_ids: [TEAM_A] }, SESSION_TOKEN)

    expect(response.status).toBe(200)
    const html = await text(response)

    expect(html).toContain(`name="team_ids" value="${TEAM_A}" checked`)
    expect(html).toContain(`team_ids=${TEAM_A}`)
  })

  test('Use a different account preserves multiple requested team_ids onto the email page', async () => {
    teams = [
      { id: TEAM_A, name: 'Alpha' },
      { id: TEAM_B, name: 'Beta' },
    ]
    const oneClick = await text(await authorizeGet({ team_ids: [TEAM_A, TEAM_B] }, SESSION_TOKEN))
    const hrefMatch = /href="([^"]+)"/.exec(oneClick)

    expect(hrefMatch).toBeTruthy()
    const switchUrl = hrefMatch![1]!.replaceAll('&amp;', '&').replace(/^\/oauth/, '')
    const loginPage = await text(
      await app.request(switchUrl, { headers: { Cookie: `nuphos_token=${SESSION_TOKEN}` } }),
    )

    expect(loginPage).toContain(`type="hidden" name="team_ids" value="${TEAM_A}"`)
    expect(loginPage).toContain(`type="hidden" name="team_ids" value="${TEAM_B}"`)
  })

  test('an unverifiable consent_token keeps requested team_ids on the email fallback page', async () => {
    const response = await authorize({
      consent_token: 'expired-or-invalid',
      team_ids: [TEAM_A],
      require_team_choice: '1',
      email: '',
      code: '',
    })

    expect(response.status).toBe(400)
    const html = await text(response)

    expect(html).toContain('Your session could not be verified')
    expect(html).toContain(`type="hidden" name="team_ids" value="${TEAM_A}"`)
    expect(html).toContain('type="hidden" name="require_team_choice" value="1"')
    expect(issued).toEqual([])
  })

  test('requested teams the person is not in show an error and require an explicit choice', async () => {
    const response = await authorizeGet({ team_ids: [TEAM_B] }, SESSION_TOKEN)

    expect(response.status).toBe(400)
    const html = await text(response)

    expect(html).toContain('teams you belong to')
    expect(html).toContain(`name="team_ids" value="${TEAM_A}"`)
    expect(html).not.toContain(`value="${TEAM_B}"`)
    expect(html).toContain('name="all_teams"')
    expect(html).toContain('name="require_team_choice"')
  })

  test('an invalid one-click selection re-renders with their teams, and an explicit all-teams choice succeeds', async () => {
    const page = await text(await authorizeGet({}, SESSION_TOKEN))
    const consentToken = hiddenValue(page, 'consent_token')!

    expect(page).not.toContain('name="require_team_choice"')

    const invalid = await authorize(
      { consent_token: consentToken, team_ids: [TEAM_B], email: '', code: '' },
      { Cookie: `nuphos_token=${SESSION_TOKEN}` },
    )

    expect(invalid.status).toBe(400)
    const invalidHtml = await text(invalid)

    expect(invalidHtml).toContain('teams you belong to')
    expect(invalidHtml).toContain(`name="team_ids" value="${TEAM_A}"`)
    expect(invalidHtml).not.toContain('type="hidden" name="team_ids"')
    expect(invalidHtml).toContain('name="all_teams"')
    expect(issued).toEqual([])

    const empty = await authorize(
      { consent_token: consentToken, require_team_choice: '1', email: '', code: '' },
      { Cookie: `nuphos_token=${SESSION_TOKEN}` },
    )

    expect(empty.status).toBe(400)
    expect(await text(empty)).toContain('Choose at least one team')
    expect(issued).toEqual([])

    const all = await authorize(
      {
        consent_token: consentToken,
        require_team_choice: '1',
        all_teams: '1',
        email: '',
        code: '',
      },
      { Cookie: `nuphos_token=${SESSION_TOKEN}` },
    )

    expect(all.status).toBe(302)
    expect(issued[0]).not.toHaveProperty('teamIds')
  })

  test('a signed-in person with no teams can finish with an explicit all-teams choice', async () => {
    teams = []
    const first = await authorizeGet({ team_ids: [TEAM_A] }, SESSION_TOKEN)

    expect(first.status).toBe(400)
    const html = await text(first)

    expect(html).toContain('teams you belong to')
    expect(html).toContain('name="all_teams"')
    expect(html).toContain('type="hidden" name="require_team_choice" value="1"')
    const consentToken = hiddenValue(html, 'consent_token')!

    expect(issued).toEqual([])

    const done = await authorize(
      {
        consent_token: consentToken,
        require_team_choice: '1',
        all_teams: '1',
        email: '',
        code: '',
      },
      { Cookie: `nuphos_token=${SESSION_TOKEN}` },
    )

    expect(done.status).toBe(302)
    expect(issued).toHaveLength(1)
    expect(issued[0]).not.toHaveProperty('teamIds')
  })

  test('one-click with a stale session enforces require_team_choice before moving to two-factor', async () => {
    mfaEnabled = true
    const page = await text(await authorizeGet({ team_ids: [TEAM_B] }, SESSION_TOKEN))
    const consentToken = hiddenValue(page, 'consent_token')!

    // Submitting empty when require_team_choice=1 must stay on one-click error, not advance to MFA.
    const empty = await authorize(
      { consent_token: consentToken, require_team_choice: '1', email: '', code: '' },
      { Cookie: `nuphos_token=${SESSION_TOKEN}` },
    )

    expect(empty.status).toBe(400)
    const emptyHtml = await text(empty)

    expect(emptyHtml).toContain('Choose at least one team')
    expect(emptyHtml).toContain('name="require_team_choice" value="1"')
    expect(emptyHtml).not.toContain('name="mfa_token"')
    expect(issued).toEqual([])

    // Selecting a valid team advances to two-factor with hidden team_ids, then team-choice after MFA.
    const stepUp = await authorize(
      {
        consent_token: consentToken,
        require_team_choice: '1',
        team_ids: [TEAM_A],
        email: '',
        code: '',
      },
      { Cookie: `nuphos_token=${SESSION_TOKEN}` },
    )

    expect(stepUp.status).toBe(200)
    const mfaHtml = await text(stepUp)

    expect(mfaHtml).toContain('Two-factor authentication')
    expect(mfaHtml).toContain(`type="hidden" name="team_ids" value="${TEAM_A}"`)
    expect(mfaHtml).toContain('type="hidden" name="require_team_choice" value="1"')
    expect(mfaHtml).not.toContain('type="checkbox"')

    const afterMfa = await authorize({
      mfa_token: hiddenValue(mfaHtml, 'mfa_token')!,
      mfa_code: '123456',
      team_ids: [TEAM_A],
      require_team_choice: '1',
      email: '',
      code: '',
    })

    expect(afterMfa.status).toBe(200)
    const choiceHtml = await text(afterMfa)

    expect(choiceHtml).toContain('Choose teams')
    expect(choiceHtml).toContain(`name="team_ids" value="${TEAM_A}" checked`)
    expect(choiceHtml).toContain('name="all_teams"')
    expect(choiceHtml).toContain('type="hidden" name="require_team_choice" value="1"')

    const token = hiddenValue(choiceHtml, 'team_choice_token')!
    const emptyAfterMfa = await authorize({
      team_choice_token: token,
      require_team_choice: '1',
      email: '',
      code: '',
    })

    expect(emptyAfterMfa.status).toBe(400)
    expect(await text(emptyAfterMfa)).toContain('Choose at least one team')
    expect(issued).toEqual([])

    const done = await authorize({
      team_choice_token: token,
      require_team_choice: '1',
      team_ids: [TEAM_A],
      email: '',
      code: '',
    })

    expect(done.status).toBe(302)
    expect(issued[0]).toMatchObject({ teamIds: [TEAM_A] })
  })
})

describe('oauth authorize two-factor flow', () => {
  test('a wrong code re-renders two-factor with hidden team_ids, then a valid code opens the team picker', async () => {
    installMfa({
      verifyMfaChallenge: async () => {
        throw new AppError(401, 'invalid_mfa_code', 'That code is not valid')
      },
    })
    const wrong = await authorize({
      mfa_token: 'mfa-token',
      mfa_code: '000000',
      team_ids: [TEAM_A],
      require_team_choice: '1',
      email: '',
      code: '',
    })

    expect(wrong.status).toBe(400)
    const wrongHtml = await text(wrong)

    expect(wrongHtml).toContain('That code is not valid')
    expect(wrongHtml).toContain(`type="hidden" name="team_ids" value="${TEAM_A}"`)
    expect(wrongHtml).toContain('type="hidden" name="require_team_choice" value="1"')
    expect(wrongHtml).not.toContain('type="checkbox"')
    expect(wrongHtml).toContain(`team_ids=${TEAM_A}`)
    expect(hiddenValue(wrongHtml, 'mfa_token')).toBe('mfa-token')
    expect(issued).toEqual([])

    installMfa(defaultMfa)
    const verified = await authorize({
      mfa_token: 'mfa-token',
      mfa_code: '123456',
      team_ids: [TEAM_A],
      require_team_choice: '1',
      email: '',
      code: '',
    })

    expect(verified.status).toBe(200)
    const choiceHtml = await text(verified)

    expect(choiceHtml).toContain('Choose teams')
    expect(choiceHtml).toContain(`name="team_ids" value="${TEAM_A}" checked`)
    expect(choiceHtml).toContain('name="all_teams"')
    expect(choiceHtml).toContain('type="hidden" name="require_team_choice" value="1"')
    const token = hiddenValue(choiceHtml, 'team_choice_token')!
    const done = await authorize({
      team_choice_token: token,
      team_ids: [TEAM_A],
      require_team_choice: '1',
      email: '',
      code: '',
    })

    expect(done.status).toBe(302)
    expect(issued[0]).toMatchObject({ teamIds: [TEAM_A] })
  })

  test('an invalid requested team carried through two-factor shows the team-choice error with explicit choice', async () => {
    mfaEnabled = true
    const step1 = await authorize({ team_ids: [TEAM_B] })

    expect(step1.status).toBe(200)
    const mfaHtml = await text(step1)

    expect(mfaHtml).toContain('Two-factor authentication')
    expect(mfaHtml).toContain(`type="hidden" name="team_ids" value="${TEAM_B}"`)

    const step2 = await authorize({
      mfa_token: hiddenValue(mfaHtml, 'mfa_token')!,
      mfa_code: '123456',
      team_ids: [TEAM_B],
      email: '',
      code: '',
    })

    expect(step2.status).toBe(400)
    const choiceHtml = await text(step2)

    expect(choiceHtml).toContain('Choose teams')
    expect(choiceHtml).toContain('teams you belong to')
    expect(choiceHtml).toContain(`name="team_ids" value="${TEAM_A}"`)
    expect(choiceHtml).toContain('name="require_team_choice" value="1"')
    expect(choiceHtml).toContain('name="all_teams"')
    expect(issued).toEqual([])
  })

  test('a person with no teams finishes an all-teams choice by email through two-factor', async () => {
    teams = []
    mfaEnabled = true
    const step1 = await authorize({ require_team_choice: '1', all_teams: '1' })

    expect(step1.status).toBe(200)
    const mfaHtml = await text(step1)

    expect(mfaHtml).toContain('Two-factor authentication')
    expect(issued).toEqual([])

    const done = await authorize({
      ...resubmitted(mfaHtml),
      mfa_token: hiddenValue(mfaHtml, 'mfa_token')!,
      mfa_code: '123456',
      email: '',
      code: '',
    })

    expect(done.status).toBe(302)
    expect(issued).toHaveLength(1)
    expect(issued[0]).not.toHaveProperty('teamIds')
  })

  test('email sign-in through two-factor still requires a team choice that was not made', async () => {
    teams = []
    mfaEnabled = true
    const mfaHtml = await text(await authorize({ require_team_choice: '1' }))
    const refused = await authorize({
      ...resubmitted(mfaHtml),
      mfa_token: hiddenValue(mfaHtml, 'mfa_token')!,
      mfa_code: '123456',
      email: '',
      code: '',
    })

    expect(refused.status).toBe(400)
    expect(await text(refused)).toContain('Choose at least one team')
    expect(issued).toEqual([])
  })
})
