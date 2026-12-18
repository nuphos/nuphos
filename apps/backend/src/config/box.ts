import { bool, boundedInt, optional, optionalList } from './env'

/**
 * Boxes: cloud machines Nuphos creates on instabox for a user, registered as that
 * user's devices through a one-time join token. One partner key for the whole
 * deployment; the feature is off when it is unset.
 */
export type BoxConfig = {
  instabox: { apiKey: string; apiUrl?: string } | null
  /** Where a Box downloads the CLI and its runtime bundle; unset means the GitHub release. */
  downloadUrl?: string
  /** vCPUs a team's running Boxes may use when its document sets no `boxVcpuLimit`; unset is unlimited. */
  defaultVcpuLimit?: number
  /**
   * Hours a month a team without its own `boxVcpuLimit` may run Boxes at `defaultVcpuLimit`.
   * Set, such a team has one Box, which Nuphos pauses when idle; unset is unlimited.
   */
  defaultMonthlyHours?: number
  /** Days (at most 30, the usage samples' retention) a free Box may go unstarted before Nuphos deletes it; unset deletes none. */
  freeDeleteAfterDays?: number
  /** Lowercase emails whose teams get no free Box: a team on the free plan whose owner is listed cannot create or start one. */
  freeBlockedEmails: string[]
  /** The billing service clients open to buy or change a plan; unset shows no Upgrade. */
  billingUrl?: string
  /** Whether the backend updates idle Boxes whose CLI does not update itself between turns (#2104). */
  autoUpdate: boolean
  /** Makes each new account's free Box an OpenRouter key for its OpenCode; unset makes none. */
  openRouterManagementKey?: string
}

const VCPU_LIMIT = { min: 0, max: 10_000 }
const MONTHLY_HOURS = { min: 0, max: 744 }
const DELETE_AFTER_DAYS = { min: 1, max: 30 }

// Each BOX_* key is the former name of its COMPUTER_* key, read only when the new one is unset.
export function boxConfig(): BoxConfig {
  const apiKey = optional('INSTABOX_API_KEY')
  const downloadUrl =
    optional('NUPHOS_COMPUTER_DOWNLOAD_URL') ??
    optional('NUPHOS_BOX_DOWNLOAD_URL') ??
    optional('BOX_DEV_DOWNLOAD_URL')
  const given = (key: string, former: string) => optional(key) ?? optional(former)

  return {
    freeBlockedEmails: optionalList('COMPUTER_FREE_BLOCKED_EMAILS').map((e) => e.toLowerCase()),
    autoUpdate: bool('COMPUTER_AUTO_UPDATE', bool('BOX_AUTO_UPDATE', true)),
    ...(downloadUrl ? { downloadUrl } : {}),
    ...(given('COMPUTER_DEFAULT_VCPU_LIMIT', 'BOX_DEFAULT_VCPU_LIMIT')
      ? {
          defaultVcpuLimit: boundedInt(
            'COMPUTER_DEFAULT_VCPU_LIMIT',
            boundedInt('BOX_DEFAULT_VCPU_LIMIT', 0, VCPU_LIMIT),
            VCPU_LIMIT,
          ),
        }
      : {}),
    ...(given('COMPUTER_DEFAULT_MONTHLY_HOURS', 'BOX_DEFAULT_MONTHLY_HOURS')
      ? {
          defaultMonthlyHours: boundedInt(
            'COMPUTER_DEFAULT_MONTHLY_HOURS',
            boundedInt('BOX_DEFAULT_MONTHLY_HOURS', 0, MONTHLY_HOURS),
            MONTHLY_HOURS,
          ),
        }
      : {}),
    ...(given('COMPUTER_FREE_DELETE_AFTER_DAYS', 'BOX_FREE_DELETE_AFTER_DAYS')
      ? {
          freeDeleteAfterDays: boundedInt(
            'COMPUTER_FREE_DELETE_AFTER_DAYS',
            boundedInt('BOX_FREE_DELETE_AFTER_DAYS', 0, DELETE_AFTER_DAYS),
            DELETE_AFTER_DAYS,
          ),
        }
      : {}),
    ...(optional('OPENROUTER_MANAGEMENT_KEY')
      ? { openRouterManagementKey: optional('OPENROUTER_MANAGEMENT_KEY') }
      : {}),
    ...(optional('NUPHOS_BILLING_URL') ? { billingUrl: optional('NUPHOS_BILLING_URL') } : {}),
    instabox: apiKey
      ? {
          apiKey,
          ...(optional('INSTABOX_API_URL') ? { apiUrl: optional('INSTABOX_API_URL') } : {}),
        }
      : null,
  }
}
