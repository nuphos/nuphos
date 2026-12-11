import { shell } from 'electron'

import * as atlas from './atlas'
import { connectorCallbackError, connectorCallbackParams } from './connector-oauth-callback'

// Canva has its own deep-link host and uses the shared connector completion flow.
export const CANVA_CALLBACK_HOST = 'canva-callback'
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000

type Pending = {
  teamId: string
  resolve: (result: CanvaBindResult) => void
  reject: (err: Error) => void
  timeout: NodeJS.Timeout
}

export type CanvaBindResult = {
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
): Promise<CanvaBindResult> {
  const { authorizeUrl, state } = await atlas.startCanvaOAuth(teamId, share)

  return new Promise<CanvaBindResult>((resolve, reject) => {
    const timeout = setTimeout(() => {
      if (pending.delete(state)) {
        atlas.cancelCanvaOAuth(teamId, state).catch(() => {})
        reject(new Error('Canva OAuth timed out — please try again.'))
      }
    }, INSTALL_TIMEOUT_MS)

    pending.set(state, { teamId, resolve, reject, timeout })
    shell.openExternal(authorizeUrl).catch(() => {
      if (pending.delete(state)) {
        clearTimeout(timeout)
        atlas.cancelCanvaOAuth(teamId, state).catch(() => {})
        reject(new Error('Could not open Canva authorization in your browser.'))
      }
    })
  })
}

export function cancelAllPending() {
  for (const [state, p] of pending) {
    clearTimeout(p.timeout)
    atlas.cancelCanvaOAuth(p.teamId, state).catch(() => {})
    p.reject(new Error('Canva OAuth cancelled'))
  }
  pending.clear()
}

// Cancel the server pending grant so a later browser approval cannot create a ghost binding.
export function cancelPending(teamId: string) {
  for (const [state, p] of pending) {
    if (p.teamId !== teamId) continue
    pending.delete(state)
    clearTimeout(p.timeout)
    atlas.cancelCanvaOAuth(teamId, state).catch(() => {})
    p.reject(new Error('Canva OAuth cancelled'))
  }
}

export function isCallbackUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl)

    return u.protocol === 'nuphos:' && u.hostname === CANVA_CALLBACK_HOST
  } catch {
    return false
  }
}

export async function handleCallback(rawUrl: string): Promise<void> {
  let parsed: URL

  try {
    parsed = new URL(rawUrl)
  } catch {
    console.warn('[canva-install] received malformed deep link')

    return
  }
  if (parsed.protocol !== 'nuphos:' || parsed.hostname !== CANVA_CALLBACK_HOST) return

  const state = parsed.searchParams.get('state')

  if (!state) {
    console.warn('[canva-install] callback missing state — ignoring')

    return
  }
  const p = pending.get(state)

  if (!p) {
    console.warn('[canva-install] callback state did not match any pending OAuth — ignoring')

    return
  }
  pending.delete(state)
  clearTimeout(p.timeout)
  const params = await connectorCallbackParams(parsed, p.teamId, atlas.completeConnectorOAuth)

  const error = params.get('error')

  if (error) {
    p.reject(connectorCallbackError('Canva', params))

    return
  }

  const bindingId = params.get('binding_id')
  const teamId = params.get('team_id') ?? p.teamId
  const accountName = params.get('account_name') ?? ''

  if (!bindingId) {
    p.reject(new Error('Canva callback missing binding_id'))

    return
  }
  p.resolve({ bindingId, teamId, accountName })
}
