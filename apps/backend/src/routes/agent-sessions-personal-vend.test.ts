import { describe, expect, test } from 'bun:test'

import { personalCredentialDetails } from '@/lib/claude-code-preview/credential-hints'
import { PERSONAL_CREDENTIAL_PROVIDERS } from '@/models/personal-credentials'
import { agentSessions } from '@/routes/agent-sessions'

// get_credential vends `credentialPath` through agentSessions.request under
// `/:sessionId/teams/:teamId/`, so every path credential-hints hands out must
// resolve to a GET route on that mount, not only under /teams/:teamId.
const MOUNT = '/:sessionId/teams/:teamId/'

function routeMatches(pattern: string, path: string): boolean {
  const a = pattern.split('/')
  const b = path.split('/')

  return a.length === b.length && a.every((part, i) => part.startsWith(':') || part === b[i])
}

describe('personal credential vending on the agent-session mount', () => {
  for (const provider of PERSONAL_CREDENTIAL_PROVIDERS) {
    test(`${provider} credentialPath resolves to a GET route`, () => {
      const { credentialPath } = personalCredentialDetails({ id: 'c-1', provider, login: 'octo' })
      const path = `/conv-1/teams/team-1/${credentialPath}`
      const found = agentSessions.routes.some(
        (r) => r.method === 'GET' && r.path.startsWith(MOUNT) && routeMatches(r.path, path),
      )

      expect(found).toBe(true)
    })
  }
})
