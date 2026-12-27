import { describe, expect, test } from 'bun:test'

import { requireTeamRole } from '@/middleware/auth'

import { useAuthMiddleware } from './doubles/auth-middleware'

// A route module builds its team-role gate once, while it loads, and Bun keeps
// that module for the whole process. A suite that installs its own gate later
// must still be the one answering, or two suites run in one `bun test` process
// see each other's gates.
const admitEveryone = (_c: unknown, next: () => Promise<void>) => next()

describe('requireTeamRole double', () => {
  // Built before anything is installed, the way a route module loaded by an
  // earlier suite builds it.
  const earlyGate = requireTeamRole('ADMINISTRATOR')

  const install = useAuthMiddleware({})

  test('a gate built earlier answers with the real check until a suite installs its own', async () => {
    let reached = false
    const c = { get: () => 'VIEWER' } as never

    await expect(
      earlyGate(c, () => {
        reached = true

        return Promise.resolve()
      }),
    ).rejects.toThrow('Requires one of: ADMINISTRATOR')
    expect(reached).toBe(false)
  })

  test('a gate built earlier follows the gate a later suite installs', async () => {
    install({ requireTeamRole: () => admitEveryone })

    let reached = false

    await earlyGate({ get: () => 'VIEWER' } as never, () => {
      reached = true

      return Promise.resolve()
    })

    expect(reached).toBe(true)
  })

  test('keeps the roles readable off the gate', () => {
    expect(earlyGate.teamRoles).toEqual(['ADMINISTRATOR'])
  })
})
