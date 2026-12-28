import { AppError } from '@/lib/errors'
import { isMfaEnabled } from '@/lib/identity/mfa'
import { createMfaChallenge } from '@/lib/identity/mfa-challenge'
import { createUserSession } from '@/lib/identity/sessions'
import { isNewSignIn, sendNewSignInAlert } from '@/lib/identity/sign-in-alert'
import { signInSource } from '@/lib/request-origin'

import type { NuphosUser } from '@/lib/identity/types'
import type { Context } from 'hono'

/** A factor that passed, and when it was checked (`signInTime`). */
export type SignIn = { user: NuphosUser; signedInAt: Date }

// Every sign-in starts its session here. `viaWebsite`: nuphos.ai's server made
// the call, so the address seen is the website's, not the visitor's.
export async function startSession(c: Context, signIn: SignIn, viaWebsite = false) {
  const { user, signedInAt } = signIn

  // With two-factor authentication on, the first factor earns only a
  // challenge; POST /auth/mfa/verify trades it and a code for the session.
  // Apps that predate it show the message, which asks them to update.
  if (await isMfaEnabled(user.id)) {
    throw new AppError(
      401,
      'mfa_required',
      'Enter the code from your authenticator app. If Nuphos does not ask for one, update the app.',
      { mfaToken: await createMfaChallenge(user.id, viaWebsite, signedInAt) },
    )
  }

  return issueSession(c, signIn, viaWebsite)
}

/** The session itself, once every factor the account requires has passed. */
export async function issueSession(c: Context, { user, signedInAt }: SignIn, viaWebsite = false) {
  const seen = signInSource(c)
  const source = viaWebsite ? { client: seen.client, userAgent: seen.userAgent } : seen
  // Compared with the account's other sessions before this one joins them.
  const isNew = await isNewSignIn(user, source)
  const token = await createUserSession(user.id, source, signedInAt)

  if (isNew) void sendNewSignInAlert(user, source)

  return { token, user }
}
