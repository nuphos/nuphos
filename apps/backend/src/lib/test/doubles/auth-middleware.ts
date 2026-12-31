import { mock } from 'bun:test'

import * as actual from '@/middleware/auth'

import { buildDouble, makeInstaller } from '../double-registry'

export const real = { ...actual }

const double = buildDouble('@/middleware/auth', actual)

// A route module calls `requireTeamRole(...)` once, while it loads, and keeps the
// gate it gets back. Bun caches that module for the whole process, so the first
// suite to load it (for example one that boots the whole app) would otherwise
// fix the gate for every later suite, whatever that suite installed. Hand out a
// gate that asks the installed double again on each request, and keeps
// `teamRoles` readable for the route table.
const resolveGate = double.requireTeamRole

double.requireTeamRole = (...allowed: Parameters<typeof actual.requireTeamRole>) => {
  const gate: ReturnType<typeof actual.requireTeamRole> = Object.assign(
    (...args: Parameters<ReturnType<typeof actual.requireTeamRole>>) =>
      resolveGate(...allowed)(...args),
    { teamRoles: resolveGate(...allowed).teamRoles },
  )

  return gate
}

await mock.module('@/middleware/auth', () => double)

export const useAuthMiddleware = makeInstaller<typeof actual>('@/middleware/auth')
