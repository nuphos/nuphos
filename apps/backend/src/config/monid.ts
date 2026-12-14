import { boundedFloat, optional } from './env'

/**
 * Managed Monid: the deployment's Monid key runs read-only Monid endpoints for
 * teams, each within an included monthly budget. Unset key turns it off.
 */
export type MonidConfig = {
  apiKey?: string
  /** The `whsec_` secret of the Monid webhook endpoint that reports run costs. */
  webhookSecret?: string
  upstreamUrl: string
  /** Monthly budget for a team without its own `monidMonthlyIncludedUsd`. */
  defaultMonthlyIncludedUsd: number
  /** The most one run may cost; every run's `maxCost` is held to it. */
  maxRunCostUsd: number
}

export function monidConfig(): MonidConfig {
  const apiKey = optional('MONID_API_KEY')?.trim()
  const webhookSecret = optional('MONID_WEBHOOK_SECRET')?.trim()

  return {
    ...(apiKey ? { apiKey } : {}),
    ...(webhookSecret ? { webhookSecret } : {}),
    // A stand-in Monid for tests; Monid's own API otherwise.
    upstreamUrl: optional('MONID_UPSTREAM_URL') ?? 'https://api.monid.ai',
    defaultMonthlyIncludedUsd: boundedFloat('MONID_DEFAULT_MONTHLY_INCLUDED_USD', 0, {
      min: 0,
      max: 100_000,
    }),
    maxRunCostUsd: boundedFloat('MONID_MAX_RUN_COST_USD', 1, { min: 0, max: 1_000 }),
  }
}
