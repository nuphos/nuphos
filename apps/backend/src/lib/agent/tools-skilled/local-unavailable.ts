// Why a computer selected for the conversation cannot run a command or open a terminal.
import { AppError } from '@/lib/errors'

/** Why a computer selected for the conversation is not offered. */
export type UnavailableReason = 'offline' | 'not_shared' | 'local_exec_off' | 'no_terminal'

/** `label` is missing for a computer no longer listed to the conversation's owner. */
export type UnavailableDevice = { deviceId: string; label?: string; reason: UnavailableReason }

const UNAVAILABLE: Record<UnavailableReason, string> = {
  offline: 'is offline: Nuphos Desktop or `nuphos agent` must be running and signed in on it',
  not_shared: 'is no longer shared with the owner of this conversation',
  local_exec_off: 'has local exec turned off by its owner',
  no_terminal: 'cannot open a terminal: its `nuphos agent` does not support one',
}

/** Why each selected computer cannot be used, one sentence each. */
export function explainUnavailable(devices: UnavailableDevice[]): string {
  return devices
    .map((d) => {
      const name = d.label ? `${d.deviceId} (${d.label})` : d.deviceId

      return `Device ${name} ${UNAVAILABLE[d.reason]}.`
    })
    .join(' ')
}

/**
 * A computer whose `nuphos agent` has no terminal is never offered one; say so when it is named.
 * `terminals` describes the computers that can open one, if any.
 */
export function noTerminal(device: string | undefined, terminals: string): string {
  const others = terminals ? ` Terminals can open on: ${terminals}.` : ''
  const subject = device ? `Device ${device} cannot` : 'No selected device can'

  return `${subject} open a terminal: terminals need a computer that is online and whose \`nuphos agent\` supports them. Use local_exec instead.${others}`
}

/** Wakes a paused Box for a command: null once it is up, else why not. A plan refusal (402) says why. */
export async function wakeRefusal(deviceId: string, wake: (() => Promise<boolean>) | undefined) {
  if (!wake) return null
  const woke = await wake().catch((error: unknown) =>
    error instanceof AppError && error.status === 402 ? error.message : false,
  )

  if (woke === true) return null
  if (woke !== false) return { reason: 'box_vcpu_limit' as const, error: woke }

  return {
    reason: 'device_unavailable' as const,
    error: `Device ${deviceId} is paused and could not be resumed; try again shortly.`,
  }
}
