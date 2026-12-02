import yaml from 'js-yaml'

import type { OnpremClusterAccess } from '../../types'

/** The order a request travels: each layer only means something once the one before passed. */
export const CHECK_LAYERS = ['reach', 'tls', 'authn', 'rbac'] as const

export type CheckLayer = (typeof CHECK_LAYERS)[number]
export type CheckState = 'ok' | 'warning' | 'failed' | 'skipped'
export type LayeredCheck = { layer: CheckLayer; state: CheckState; detail?: string }

const TLS_FAILURE = /certificate|issuer|self[- ]signed|x509|tls|ssl/i
const AUTHN_FAILURE = /\b401\b|unauthori[sz]ed|expired/i
const RBAC_FAILURE = /\b403\b|forbidden|not allowed/i

/** Which layer an unreachable readout broke at, read from the backend's own wording. */
function failedLayer(reason: string): CheckLayer {
  if (TLS_FAILURE.test(reason)) return 'tls'
  if (AUTHN_FAILURE.test(reason)) return 'authn'
  if (RBAC_FAILURE.test(reason)) return 'rbac'

  return 'reach'
}

export function layeredChecks(access: OnpremClusterAccess): LayeredCheck[] {
  if (!access.reachable) {
    const reason = access.unreachableReason ?? ''
    const broken = CHECK_LAYERS.indexOf(failedLayer(reason))

    return CHECK_LAYERS.map((layer, i) => {
      if (i < broken) return { layer, state: 'ok' }

      return i === broken ? { layer, state: 'failed', detail: reason } : { layer, state: 'skipped' }
    })
  }

  return [
    { layer: 'reach', state: 'ok', detail: access.serverVersion },
    { layer: 'tls', state: 'ok' },
    { layer: 'authn', state: 'ok', detail: access.identity?.username },
    rbacCheck(access.permissions),
  ]
}

function rbacCheck(permissions: OnpremClusterAccess['permissions']): LayeredCheck {
  if (!permissions) return { layer: 'rbac', state: 'warning' }
  if (permissions.canWrite === null || !permissions.summary.length) {
    return { layer: 'rbac', state: 'warning', detail: permissions.incompleteReason }
  }

  return { layer: 'rbac', state: permissions.canWrite ? 'ok' : 'warning' }
}

export type KubeconfigAuth = 'token' | 'client-certificate' | 'exec' | 'none'

export type KubeconfigFacts = {
  server: string | null
  hasCa: boolean
  auth: KubeconfigAuth
  /** Only resolvable from a pod in the cluster, so only usable through the relay. */
  inClusterServer: boolean
}

/** What a pasted kubeconfig says about itself, before anything leaves this machine. */
export function inspectKubeconfig(text: string): KubeconfigFacts | null {
  let doc: unknown

  try {
    doc = yaml.load(text)
  } catch {
    return null
  }
  const config = doc as {
    clusters?: { cluster?: { server?: string; 'certificate-authority-data'?: string } }[]
    users?: { user?: Record<string, unknown> }[]
  } | null
  const cluster = config?.clusters?.[0]?.cluster

  if (!cluster) return null
  const server = typeof cluster.server === 'string' ? cluster.server : null

  return {
    server,
    hasCa: Boolean(cluster['certificate-authority-data']),
    auth: authOf(config?.users?.[0]?.user),
    inClusterServer: server ? /\/\/kubernetes\.default(\.svc)?([.:/]|$)/.test(server) : false,
  }
}

function authOf(user: Record<string, unknown> | undefined): KubeconfigAuth {
  if (!user) return 'none'
  if ('exec' in user) return 'exec'
  if (typeof user.token === 'string') return 'token'
  if (user['client-certificate-data'] && user['client-key-data']) return 'client-certificate'

  return 'none'
}
