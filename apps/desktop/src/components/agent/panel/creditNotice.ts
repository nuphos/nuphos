import { usageTone } from '../../../lib/runtimeQuota.ts'

import type { SessionConfigState } from '../../../api/session-config-types'
import type { QuotaTone } from '../../../lib/runtimeQuota'
import type { RuntimeInstance, RuntimeQuota } from '../../../types/runtime'

/**
 * A new account's first Box comes with $1 of OpenRouter credit for one free model, which its
 * OpenCode uses until the person connects a model of their own (the backend's box-openrouter).
 * The backend reports what is left as this window on that OpenCode (runtime-quota-credit).
 */
export const GIFT_MODEL = 'openrouter/deepseek/deepseek-v4.1-flash'
/** GIFT_MODEL as OpenCode names it, for pages with no session of that model to ask. */
export const GIFT_MODEL_NAME = 'DeepSeek V4.1 Flash'
/** What a Box's key is capped at when its usage does not say: the backend's GIFT_USD. */
export const GIFT_USD = 1
export const FREE_CREDIT_WINDOW = 'free_credit'
/** Under a cent left buys no reply: it is used up. */
const USED_UP_USD = 0.01
/** Twenty cents of the dollar left, the same line as the usage bar's warning at 80% used. */
const LOW_USD = 0.2

export type FreeCredit = { remainingUsd: number; usedPercent: number; limitUsd?: number }

/** Whether this model spends the free credit: the gift model, or one of its variants. */
export function onGiftModel(model: string | undefined): boolean {
  return Boolean(model) && (model === GIFT_MODEL || Boolean(model?.startsWith(`${GIFT_MODEL}/`)))
}

/** Whether a runtime's usage reports free credit at all. */
export function reportsFreeCredit(quota: RuntimeQuota | undefined): boolean {
  return Boolean(quota?.windows.some((window) => window.id === FREE_CREDIT_WINDOW))
}

/**
 * A runtime's usage as the picker, the agent ranking and Billing read it: the free credit only
 * while the runtime still answers with the gift model. A Box whose OpenCode moved to a model of
 * its own no longer spends the credit, so an empty one says nothing about it. Unknown: dropped.
 */
export function giftQuotas(
  quotas: ReadonlyMap<string, RuntimeQuota>,
  modelOf: (runtimeId: string) => string | undefined,
): ReadonlyMap<string, RuntimeQuota> {
  if (![...quotas.values()].some(reportsFreeCredit)) return quotas

  return new Map(
    [...quotas].map(([runtimeId, quota]) => [
      runtimeId,
      reportsFreeCredit(quota) && !onGiftModel(modelOf(runtimeId))
        ? { ...quota, windows: quota.windows.filter((window) => window.id !== FREE_CREDIT_WINDOW) }
        : quota,
    ]),
  )
}

/**
 * What is left of the free credit while the selected agent spends it: the Box's own OpenCode
 * on the free model. Another model, another agent, or no reading yet: null.
 */
export function freeCredit(
  instance: Pick<RuntimeInstance, 'provider' | 'local'> | undefined,
  quota: RuntimeQuota | undefined,
  model: string | undefined,
): FreeCredit | null {
  if (instance?.provider !== 'opencode' || !instance.local?.box) return null
  if (!onGiftModel(model)) return null

  return quotaCredit(quota)
}

/** The free credit a runtime's usage reports, whatever model it answers with; null without one. */
export function quotaCredit(quota: RuntimeQuota | undefined): FreeCredit | null {
  const window = quota?.available
    ? quota.windows.find((entry) => entry.id === FREE_CREDIT_WINDOW)
    : undefined

  if (window?.remainingUsd === undefined) return null

  return {
    remainingUsd: window.remainingUsd,
    usedPercent: window.usedPercent,
    ...(window.limitUsd === undefined ? {} : { limitUsd: window.limitUsd }),
  }
}

/** Each Box OpenCode whose usage reports free credit, with what is left, by Box name. */
export function creditBoxes(
  instances: readonly RuntimeInstance[],
  quotas: ReadonlyMap<string, RuntimeQuota>,
): { instance: RuntimeInstance; box: string; credit: FreeCredit }[] {
  return instances
    .flatMap((instance) => {
      const credit = instance.local?.box ? quotaCredit(quotas.get(instance.id)) : null

      return credit
        ? [{ instance, box: instance.local?.deviceLabel ?? instance.label, credit }]
        : []
    })
    .sort((a, b) => a.box.localeCompare(b.box))
}

/** The usage bar's tone for the credit: its warning when low, red from 95% used. */
export function creditTone(credit: FreeCredit): QuotaTone {
  if (creditUsedUp(credit)) return 'exhausted'
  const tone = usageTone(credit.usedPercent)

  return tone === 'ok' && creditRunningLow(credit) ? 'warning' : tone
}

export function creditUsedUp(credit: FreeCredit): boolean {
  return credit.remainingUsd < USED_UP_USD || credit.usedPercent >= 100
}

export function creditRunningLow(credit: FreeCredit): boolean {
  return credit.remainingUsd <= LOW_USD || usageTone(credit.usedPercent) !== 'ok'
}

/** "$0.18": two decimals, rounded down so it never says more is left than is. */
export function formatCredit(usd: number): string {
  // Whole micro-dollars first, so 0.29 is not read as 0.28999… and floored to 0.28.
  const cents = Math.floor(Math.round(Math.max(0, usd) * 1e6) / 1e4)

  return `$${(cents / 100).toFixed(2)}`
}

/** How much of the bar is still full, floored like quotaLeftPercent; empty once used up. */
export function creditLeftPercent(credit: FreeCredit): number {
  if (creditUsedUp(credit)) return 0

  return Math.max(0, Math.min(100, Math.floor(100 - credit.usedPercent)))
}

/** The model an agent answers with, as its settings report it. */
export function currentModel(config: SessionConfigState | undefined): string | undefined {
  return config?.options.find((option) => option.kind === 'model')?.currentValue || undefined
}
