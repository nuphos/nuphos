// Who this window signs in as, read once per page load. Every account change
// reloads every window (electron/main/account-leave.ts), so nothing here has
// to be refetched, invalidated or cancelled: the next account is the next page.

import { api } from '../api'
import { claimComposerDrafts } from '../components/agent/panel/composerDrafts'
import { startSidebarAccount } from '../components/sidebar/sidebarModeStore'
import { identifyUser } from '../lib/analytics'

import { setStorageAccount } from './accountStorage'

import type { AccountSummary, UserInfo } from '../types'

export type AuthState =
  { status: 'anonymous'; accounts: AccountSummary[] } | { status: 'authenticated'; user: UserInfo }

/** The accounts signed in on this computer; none if the list cannot be read. */
function readAccounts(): Promise<AccountSummary[]> {
  return api.authListAccounts().catch(() => [])
}

/**
 * Makes `user` the one this page shows. The account's key is settled before
 * the workspace reads anything stored for it.
 */
export async function enterAs(user: UserInfo): Promise<AuthState> {
  const accounts = await readAccounts()

  // Without the list, state is still kept apart: under the user, never unscoped.
  const account = accounts.find((a) => a.active)?.key ?? `${user.id}@unlisted`

  setStorageAccount(account)
  startSidebarAccount(account)
  identifyUser(user)
  claimComposerDrafts(user.id)

  return { status: 'authenticated', user }
}

async function readStartup(): Promise<AuthState> {
  const status = await api.authStatus().catch(() => ({ loggedIn: false }) as const)

  if (status.loggedIn) return enterAs(status.user)

  startSidebarAccount(null)

  return { status: 'anonymous', accounts: await readAccounts() }
}

let startup: Promise<AuthState> | null = null

/** The same promise for the page's lifetime, as `use()` needs. */
export function startupAuth(): Promise<AuthState> {
  startup ??= readStartup()

  return startup
}
