import { describe, expect, test } from 'bun:test'

import { PERSONAL_CREDENTIAL_PROVIDERS } from '@/models/personal-credential-providers'
import routeAccess from '@/routes/route-access.json'

import { personalCredentialDetails } from './credential-hints'

describe('personalCredentialDetails', () => {
  test.each(['github', 'linear', 'gmail'] as const)(
    'the %s hint names the connectionId to pass',
    (provider) => {
      const { hint } = personalCredentialDetails({ id: 'conn-1', provider, login: 'me' })

      expect(hint).toContain('connectionId is conn-1')
    },
  )

  // get_credential vends credentialPath under the session's team mount, so the path
  // must be a route there, not only under /teams/:teamId. The route access test keeps
  // the table equal to the routes the app serves.
  for (const provider of PERSONAL_CREDENTIAL_PROVIDERS) {
    test(`the ${provider} credentialPath is served under the agent-session mount`, () => {
      const { credentialPath } = personalCredentialDetails({ id: 'conn-1', provider, login: 'me' })
      const route = credentialPath.replace(`/${provider}/`, '/:provider/')

      expect(routeAccess).toHaveProperty([`GET /agent-sessions/:sessionId/teams/:teamId/${route}`])
    })
  }
})
