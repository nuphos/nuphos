import { cliTokenKind, mintPrincipal } from '@/lib/identity/principal'

import type { CliTokenPrincipal } from '@/lib/identity/cli-tokens'

/** What the sign-in makes of this CLI token, or of a session when there is none. */
export const signIn = (userId: string, cliToken?: unknown) =>
  mintPrincipal(cliToken ? cliTokenKind(cliToken as CliTokenPrincipal) : 'session', userId)
