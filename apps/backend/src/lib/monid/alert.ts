// The operator's alert for when the deployment's Monid account refuses work, and
// what the team is told instead.

import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { logEvent } from '@/lib/observability'

const CONTROLS_TIMEOUT_MS = 5000

type Control = {
  controlType?: unknown
  holdAmount?: unknown
  snapshot?: { availableAmount?: unknown }
}

/** Alerts the operator, and returns what the team is told instead. */
export function accountUnavailable(
  reason: 'key_rejected' | 'wallet_exhausted' | 'run_blocked',
  details: Record<string, unknown> = {},
) {
  logEvent('error', 'monid.account_unavailable', { reason, ...details })

  return new AppError(
    503,
    'monid_unavailable',
    "The managed Monid service is temporarily unavailable on the server's side, not because of your team's budget. Try again later, or select your own Monid API key from Nuphos Vault for this conversation.",
  )
}

/**
 * A run a workspace control refused. `run` is what Monid said about it; the alert
 * goes out whether or not its controls can be read.
 */
export async function blockedRun(run: unknown, teamId: string | undefined) {
  const { runId } = (run ?? {}) as { runId?: unknown }
  const id = typeof runId === 'string' ? runId : undefined
  const control = id ? await lookUpControl(id) : undefined

  return accountUnavailable('run_blocked', {
    runId: id,
    teamId,
    controlType: control?.controlType,
    availableUsd: control?.snapshot?.availableAmount,
    holdUsd: control?.holdAmount,
  })
}

// The controls belong to the workspace: naming a tenant returns none of them.
async function lookUpControl(runId: string): Promise<Control | undefined> {
  try {
    const res = await fetch(
      `${config.monid.upstreamUrl}/v1/runs/${encodeURIComponent(runId)}/controls`,
      {
        headers: { authorization: `Bearer ${config.monid.apiKey ?? ''}` },
        signal: AbortSignal.timeout(CONTROLS_TIMEOUT_MS),
      },
    )
    const body = res.ok ? ((await res.json()) as { items?: Control[] }) : undefined

    return body?.items?.[0]
  } catch {
    return undefined
  }
}
