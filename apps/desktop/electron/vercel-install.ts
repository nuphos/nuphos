import { shell } from 'electron'

import * as atlas from './atlas'
import { connectorCallbackError, connectorCallbackParams } from './connector-oauth-callback'

// Vercel has its own deep-link host and uses the shared connector completion flow.
export const VERCEL_CALLBACK_HOST = 'vercel-callback'
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000

type Pending = {
  teamId: string
  resolve: (result: VercelBindResult) => void
  reject: (err: Error) => void
  timeout: NodeJS.Timeout
}

export type VercelBindResult = {
  bindingId: string
  teamId: string
  accountName: string
}

const pending = new Map<string, Pending>()

/** Whether a callback's state still belongs to an attempt in progress. */
export const hasPending = (state: string) => pending.has(state)

export async function startInstall(
  teamId: string,
  share?: atlas.BindingShare,
): Promise<VercelBindResult> {
  const { authorizeUrl, state } = await atlas.startVercelOAuth(teamId, share)

  return new Promise<VercelBindResult>((resolve, reject) => {
    const timeout = setTimeout(() => {
      if (pending.delete(state)) {
        atlas.cancelVercelOAuth(teamId, state).catch(() => {})
        reject(new Error('Vercel OAuth timed out — please try again.'))
      }
    }, INSTALL_TIMEOUT_MS)

    pending.set(state, { teamId, resolve, reject, timeout })
    shell.openExternal(authorizeUrl).catch(() => {
      if (pending.delete(state)) {
        clearTimeout(timeout)
        atlas.cancelVercelOAuth(teamId, state).catch(() => {})
        reject(new Error('Could not open Vercel authorization in your browser.'))
      }
    })
  })
}

export function cancelAllPending() {
  for (const [state, p] of pending) {
    clearTimeout(p.timeout)
    atlas.cancelVercelOAuth(p.teamId, state).catch(() => {})
    p.reject(new Error('Vercel OAuth cancelled'))
  }
  pending.clear()
}

// Cancel the server pending grant so a later browser approval cannot create a ghost binding.
export function cancelPending(teamId: string) {
  for (const [state, p] of pending) {
    if (p.teamId !== teamId) continue
    pending.delete(state)
    clearTimeout(p.timeout)
    atlas.cancelVercelOAuth(teamId, state).catch(() => {})
    p.reject(new Error('Vercel OAuth cancelled'))
  }
}

export function isCallbackUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl)

    return u.protocol === 'nuphos:' && u.hostname === VERCEL_CALLBACK_HOST
  } catch {
    return false
  }
}

export async function handleCallback(rawUrl: string): Promise<void> {
  let parsed: URL

  try {
    parsed = new URL(rawUrl)
  } catch {
    console.warn('[vercel-install] received malformed deep link')

    return
  }
  if (parsed.protocol !== 'nuphos:' || parsed.hostname !== VERCEL_CALLBACK_HOST) return

  const state = parsed.searchParams.get('state')

  if (!state) {
    console.warn('[vercel-install] callback missing state — ignoring')

    return
  }
  const p = pending.get(state)

  if (!p) {
    console.warn('[vercel-install] callback state did not match any pending OAuth — ignoring')

    return
  }
  pending.delete(state)
  clearTimeout(p.timeout)
  const params = await connectorCallbackParams(parsed, p.teamId, atlas.completeConnectorOAuth)

  const error = params.get('error')

  if (error) {
    p.reject(connectorCallbackError('Vercel', params))

    return
  }

  const bindingId = params.get('binding_id')
  const teamId = params.get('team_id') ?? p.teamId
  const accountName = params.get('account_name') ?? ''

  if (!bindingId) {
    p.reject(new Error('Vercel callback missing binding_id'))

    return
  }
  p.resolve({ bindingId, teamId, accountName })
}
