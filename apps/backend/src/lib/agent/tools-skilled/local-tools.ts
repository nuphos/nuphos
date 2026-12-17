import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import { AppError } from '@/lib/errors'
import { assertConversationSendable } from '@/routes/agent/team-scope'

import { dispatchLocalExec } from '../devices/dispatch'
import { isActiveTeamMember } from '../devices/store'

import { clientToolWithLabel, withLabel } from './labeling'
import { createLocalExecAudit } from './local-tools-audit'

import type { AgentSessionOrigin } from '@/lib/agent/message-origin'

export type LocalExecDevice = {
  /** Persistent transport owner, distinct from the acting viewer of a Box. */
  ownerUserId?: string
  deviceId: string
  label: string
  /** For a Box that is offline right now: resumes it and resolves once its tunnel is back. */
  wake?: () => Promise<boolean>
}

export type LocalExecTurn = {
  /** The acting user; a shared Box can have a different transport owner. */
  userId: string
  conversationOwnerUserId?: string
  teamId: string
  sessionId: string
  origin: AgentSessionOrigin
  /** Selected computers this tool cannot use, so a refusal can say why. */
  unavailable?: UnavailableDevice[]
}

/** Why a computer selected for the conversation is not offered. */
export type UnavailableReason = 'offline' | 'not_shared' | 'local_exec_off' | 'no_terminal'

export type UnavailableDevice = { deviceId: string; label: string; reason: UnavailableReason }

export type LocalExecToolResult =
  { stdout: string; stderr: string; exitCode: number } | { error: string }

/**
 * Client tools that still run in the Electron renderer via the classic
 * client-tool/decision-wait flow: port-forwards and attachment transfer.
 * `local_exec` is no longer one of these — see createLocalExecTool below.
 */
export function createLocalTools(localToolsEnabled: boolean): Record<string, unknown> {
  const localTools: Record<string, unknown> = {}

  if (!localToolsEnabled) return localTools

  // Port-forward bridge: routes to the desktop's typed @kubernetes/client-node
  // port-forward implementation (apps/desktop/electron/k8s.ts), so the forward
  // appears in the bottom-bar UI, runs on the user's machine (not the sandbox
  // pod), and is reachable as http://localhost:<localPort>.
  const portForwardTargetSchema = z.object({
    kind: z.enum(['service', 'pod']).describe('Resource kind to forward'),
    name: z.string().describe('Resource name'),
    port: z
      .number()
      .int()
      .min(1)
      .max(65535)
      .describe('Service port or pod containerPort to forward'),
  })

  localTools.port_forward_start = clientToolWithLabel(
    "Forward a Kubernetes service/pod port to a port on the user's local machine via the Nuphos desktop port-forwarder. " +
      'ALWAYS prefer this over `kubectl port-forward` (either via `bash` in the sandbox, or via `local_exec`). Reasons: ' +
      '(1) the forward appears in the desktop UI so the user can see / stop it; ' +
      "(2) a forward opened inside the sandbox pod is unreachable from the user's machine — only this tool runs on their machine; " +
      '(3) on failure you get a structured error, not a kubectl stderr to parse. ' +
      'Returns { ok: true, info: { id, context, namespace, podName, targetPort, localPort, startedAt } }. ' +
      'Tell the user `http://localhost:<localPort>` and mention they can stop it from the bottom bar.',
    {
      context: z
        .string()
        .describe(
          "kubeconfig context name. If you don't know which context, the current conversation is bound to one — ask the user or look at the conversation context.",
        ),
      namespace: z.string().describe('Kubernetes namespace'),
      target: portForwardTargetSchema,
      localPort: z
        .number()
        .int()
        .min(0)
        .max(65535)
        .optional()
        .describe(
          'Preferred local port. Omit or pass 0 to let the OS pick a free port (recommended).',
        ),
    },
  )

  localTools.port_forward_stop = clientToolWithLabel(
    'Stop a port-forward previously opened by port_forward_start (or a forward the user opened from the UI). ' +
      "Pass the `id` from port_forward_start's `info.id` or from port_forward_list. " +
      "No re-approval prompt — uses the session's already-granted local-action permission.",
    {
      id: z
        .string()
        .describe('The port-forward id returned by port_forward_start / port_forward_list'),
    },
  )

  localTools.port_forward_list = clientToolWithLabel(
    "List active port-forwards on the user's machine. Returns every forward the desktop is currently running, " +
      'whether opened by you (via port_forward_start) or by the user from the UI. ' +
      'Useful before opening a new one (avoid duplicates) or when the user asks you to stop "the one you just made".',
    {},
  )

  return localTools
}

/** The requested device when available, else the only available one. */
export function pickDevice(
  devices: LocalExecDevice[],
  requested: string | undefined,
): string | undefined {
  if (requested) return devices.some((d) => d.deviceId === requested) ? requested : undefined

  return devices.length === 1 ? devices[0]?.deviceId : undefined
}

export function describeDevices(devices: LocalExecDevice[]): string {
  return devices.map((d) => `${d.deviceId} (${d.label})`).join(', ')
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

const UNAVAILABLE: Record<UnavailableReason, string> = {
  offline: 'is offline: Nuphos Desktop or `nuphos agent` must be running and signed in on it',
  not_shared: 'is no longer shared with the owner of this conversation',
  local_exec_off: 'has local exec turned off by its owner',
  no_terminal: 'cannot open a terminal: its `nuphos agent` does not support one',
}

/** Why each selected computer cannot be used, one sentence each. */
export function explainUnavailable(devices: UnavailableDevice[]): string {
  return devices.map((d) => `Device ${d.deviceId} (${d.label}) ${UNAVAILABLE[d.reason]}.`).join(' ')
}

/** A computer whose `nuphos agent` has no terminal is never offered one; say so when it is named. */
function noTerminal(device: string | undefined, devices: LocalExecDevice[]): string {
  const others = devices.length ? ` Terminals can open on: ${describeDevices(devices)}.` : ''
  const subject = device ? `Device ${device} cannot` : 'No selected device can'

  return `${subject} open a terminal: terminals need a computer that is online and whose \`nuphos agent\` supports them. Use local_exec instead.${others}`
}

/**
 * `local_exec` runs on the backend: it dispatches the command to a Desktop
 * device over its existing WebSocket tunnel and receives the result on that
 * same stream, rather than blocking the whole turn on a client-tool
 * decision wait. `devices` is the set already selected for this conversation
 * AND currently online AND opted in — resolved fresh per turn by the caller.
 */
export function createLocalExecTool(
  devices: LocalExecDevice[],
  turn: LocalExecTurn,
  purpose: 'exec' | 'terminal' = 'exec',
): unknown {
  const audit = createLocalExecAudit(devices, turn)

  return withLabel(
    {
      description:
        "Execute a shell command on one of the user's local devices (the conversation-selected Desktop machines that allow local exec and are currently online). " +
        "You CAN operate on the user's local files and apps with this — listing, reading, moving, or deleting their files when asked. Never claim you cannot touch the local machine while this tool is available. " +
        'Returns the output and exit code of a command that exits on its own: npm, docker, git, make, cargo, gcloud, aws, etc. A command still running after about 40 seconds is stopped. ' +
        'Send commands directly. NEVER use this tool to launch or drive Terminal, iTerm, Windows Terminal or another terminal app to execute commands (including open -a Terminal, AppleScript/osascript do script or GUI keyboard automation). Use local_terminal for a terminal/dock request; if unavailable, report it rather than launching another app. ' +
        "For cloud operations, use sandbox bash when Nuphos-managed credentials work; use local_exec when the fix requires the user's locally authenticated cloud CLI, including scoped connector permission changes on a device already signed in to the matching CLI with administration access. Verify the local cloud account and identity first. " +
        "IMPORTANT: do NOT use this to run `kubectl port-forward`. Use the typed `port_forward_start` tool instead — `kubectl port-forward` via shell leaves no UI state, the user can't see or stop the forward, and a forward opened inside the sandbox is unreachable from the user's machine.",
      execute: async ({
        command,
        device,
      }: {
        command: string
        device?: string
      }): Promise<LocalExecToolResult> => {
        const requestedAt = new Date()
        // Why a selected computer is not offered: the named one, else all of them.
        const why = (turn.unavailable ?? []).filter((d) => !device || d.deviceId === device)
        const refused = why.filter((d) => d.reason !== 'no_terminal')

        if (
          purpose === 'terminal' &&
          (device || devices.length === 0) &&
          !pickDevice(devices, device)
        )
          return {
            error: refused.length ? explainUnavailable(refused) : noTerminal(device, devices),
          }
        if (devices.length === 0) {
          return {
            error: why.length
              ? `No selected device can run commands now. ${explainUnavailable(why)}`
              : 'No local device is usable in this conversation. Either none is selected in its credential selector, or the selected one is offline: Nuphos Desktop must be open and signed in on it, with local exec allowed. list_credentials shows which.',
          }
        }
        const deviceId = pickDevice(devices, device)

        if (!deviceId) {
          const choices = `pass device=<deviceId>, one of: ${describeDevices(devices)}.`

          if (!device) return { error: `Multiple devices are available; ${choices}` }
          await audit(device, command, requestedAt, {
            outcome: 'rejected',
            reason: 'device_unavailable',
          })

          return {
            error: why.length
              ? `${explainUnavailable(why)} Otherwise ${choices}`
              : `Device ${device} is not available; ${choices}`,
          }
        }
        if (!(await isActiveTeamMember(turn.userId, turn.teamId))) {
          await audit(deviceId, command, requestedAt, {
            outcome: 'rejected',
            reason: 'not_team_member',
          })

          return { error: 'You are no longer a member of this team.' }
        }
        if (!(await assertConversationSendable(turn.sessionId, turn.userId, turn.teamId)))
          return { error: 'This conversation is no longer available.' }

        // A Box that idled into a pause is resumed now, for this command, not for every turn.
        const wake = devices.find((candidate) => candidate.deviceId === deviceId)?.wake

        const refusal = await wakeRefusal(deviceId, wake)

        if (refusal) {
          await audit(deviceId, command, requestedAt, {
            outcome: 'rejected',
            reason: refusal.reason,
          })

          return { error: refusal.error }
        }
        const operationId = randomUUID()

        await audit(deviceId, command, requestedAt, { operationId, outcome: 'unknown' })
        const dispatchedAt = new Date()
        let outcome: Awaited<ReturnType<typeof dispatchLocalExec>>

        try {
          outcome = await dispatchLocalExec(
            turn.conversationOwnerUserId ?? turn.userId,
            deviceId,
            command,
            {
              teamId: turn.teamId,
              ...(purpose === 'terminal' ? { purpose } : {}),
            },
          )
        } catch (err) {
          await audit(deviceId, command, requestedAt, {
            outcome: 'error',
            dispatchedAt,
            operationId,
            reason: 'dispatch_failed',
          })
          throw err
        }

        if (outcome.status === 'ok') {
          await audit(deviceId, command, requestedAt, {
            outcome: 'ok',
            dispatchedAt,
            operationId,
            exitCode: outcome.result.exitCode,
          })

          return outcome.result
        }
        const { error, ...failure } = {
          device_disconnected: {
            outcome: 'device_offline' as const,
            error: 'Device disconnected while the command was running.',
          },
          unsupported: {
            outcome: 'rejected' as const,
            reason: 'unsupported',
            error:
              purpose === 'terminal'
                ? `Device ${deviceId} does not support terminals; use local_exec there instead.`
                : `Device ${deviceId} does not support local commands.`,
          },
          timeout: {
            outcome: 'timeout' as const,
            error: 'Timed out waiting for the device to run the command.',
          },
        }[outcome.status]

        await audit(deviceId, command, requestedAt, { ...failure, dispatchedAt, operationId })

        return { error }
      },
    },
    {
      command: z.string().describe('Shell command to run on the local device'),
      device: z
        .string()
        .optional()
        .describe(
          'deviceId to run on. Omit it when only one device is available; otherwise the error lists the current device ids.',
        ),
    },
  )
}
