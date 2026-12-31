// The operator's alert for when the deployment's Monid account refuses work, and
// what the team is told instead.

import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { logEvent } from '@/lib/observability'

const CONTROLS_TIMEOUT_MS = 5000

type Control = {
  controlType?: unknown
  requiredAmount?: unknown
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
 * A run a workspace control refused. `run` is what Monid said about it; the
 * controls are looked up when it lists none, and the alert goes out either way.
 */
export async function blockedRun(run: unknown, teamId: string | undefined) {
  const { runId, controls } = (run ?? {}) as { runId?: unknown; controls?: unknown }
  const id = typeof runId === 'string' ? runId : undefined
  const control =
    firstControl(controls) ?? (id ? firstControl(await lookUpControls(id)) : undefined)

  return accountUnavailable('run_blocked', {
    runId: id,
    teamId,
    controlType: control?.controlType,
    availableUsd: control?.snapshot?.availableAmount,
    holdUsd: control?.requiredAmount,
  })
}

function firstControl(body: unknown): Control | undefined {
  const list = Array.isArray(body) ? body : (body as { controls?: unknown } | null)?.controls

  return Array.isArray(list) ? (list[0] as Control | undefined) : undefined
}

// The controls belong to the workspace, so no tenant is named.
async function lookUpControls(runId: string): Promise<unknown> {
  try {
    const res = await fetch(
      `${config.monid.upstreamUrl}/v1/runs/${encodeURIComponent(runId)}/controls`,
      {
        headers: { authorization: `Bearer ${config.monid.apiKey ?? ''}` },
        signal: AbortSignal.timeout(CONTROLS_TIMEOUT_MS),
      },
    )

    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}
