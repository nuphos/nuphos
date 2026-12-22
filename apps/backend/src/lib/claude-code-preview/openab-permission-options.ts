// Picking the agent's own options to answer a permission request.
import type { OpenAbPermissionOption, OpenAbPermissionOutcome } from './openab-acp-session'

export const cancelled = (): OpenAbPermissionOutcome => ({ outcome: { outcome: 'cancelled' } })

export function optionById(
  options: OpenAbPermissionOption[],
  optionId: unknown,
): OpenAbPermissionOption | undefined {
  return typeof optionId === 'string'
    ? options.find((option) => option.optionId === optionId)
    : undefined
}

export function allowOnce(options: OpenAbPermissionOption[]): OpenAbPermissionOption | undefined {
  return options.find((option) => option.kind === 'allow_once')
}

/** A reject lets the turn go on with the refusal; a cancel ends it. */
export function deniedOutcome(
  options: OpenAbPermissionOption[],
  answer: 'cancel' | 'reject',
): OpenAbPermissionOutcome {
  const rejected =
    answer === 'reject' ? options.find((option) => option.kind === 'reject_once') : undefined

  return rejected ? { outcome: { outcome: 'selected', optionId: rejected.optionId } } : cancelled()
}
