// A device tool sends one call frame down the owner's device tunnel and waits for its result
// frame, answering any approval prompt the device raises on the way. `local_cua` and
// `local_browser` are the two; each only names its stream and frame.
import { randomUUID } from 'node:crypto'

import { recordDeviceExecAudit } from '@/lib/agent/devices/audit'
import { tunnelBus } from '@/lib/agent/devices/local-runtime/bus'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import {
  DeviceRuntimeSocket,
  UNSUPPORTED_CLOSE_CODE,
} from '@/lib/agent/devices/local-runtime/socket'
import { requireDeviceUse } from '@/lib/agent/devices/manage-access'
import { isActiveTeamMember } from '@/lib/agent/devices/store'
import { describeDevices, pickDevice } from '@/lib/agent/tools-skilled/local-tools'
import { toolError } from '@/lib/mcp/protocol'
import { logError } from '@/lib/observability'
import { answerTexts, encryptedTurn, plaintextRefused, updateNuphos } from '@/lib/team-encryption'
import { assertConversationSendable } from '@/routes/agent/team-scope'

import { TOOL_PRESENTATION_FRAME } from '../preview-tool-presentation'
import { publishPreviewFrame } from '../run-frame-bridge'

import { approveAppForComputerUse } from './local-cua-approval'
import { resolveAvailableLocalExecDevices } from './local-exec'

import type { PreviewToolContext } from '../preview-tool-context'
import type { DeviceExecOutcome as DeviceOutcome } from '@/lib/agent/devices/audit'
import type { ToolResult } from '@/lib/mcp/protocol'
import type { EncryptedTurn } from '@/lib/team-encryption'

/** Covers a human approval (two minutes) plus the call itself. */
export const DEVICE_TOOL_TIMEOUT_MS = 4 * 60_000

type DeviceMessage =
  | { t: 'elicit'; id: string; message: string; meta: Record<string, unknown> }
  | { t: 'result'; result: ToolResult }

export type DeviceToolDeps = {
  devices: (
    ctx: PreviewToolContext,
  ) => Promise<{ deviceId: string; label: string; box?: boolean }[]>
  isMember: (userId: string, teamId: string) => Promise<boolean>
  /** The device's transport owner when the actor may run commands on it now, else null. */
  owner: (ctx: PreviewToolContext, deviceId: string) => Promise<string | null>
  connect: (
    ctx: PreviewToolContext,
    deviceId: string,
    ownerUserId: string,
    purpose: DeviceTool['purpose'],
    e2e?: EncryptedTurn,
  ) => Pick<DeviceRuntimeSocket, 'addEventListener' | 'send' | 'close' | 'connect'>
  approve: (
    ctx: PreviewToolContext,
    request: { message: string; meta: Record<string, unknown> },
  ) => Promise<boolean>
  publish: typeof publishPreviewFrame
  audit: typeof recordDeviceExecAudit
  timeoutMs: number
}

/** A tool that sends one call frame to a device and waits for its result frame. */
export type DeviceTool = {
  name: string
  /** How errors name the tool to the model. */
  label: string
  purpose: 'cua' | 'browser'
  /** Why the arguments cannot make a call, if they cannot. */
  invalid: (args: Record<string, unknown>) => string | undefined
  /** The call frame's fields beyond session and turn. */
  frame: (
    args: Record<string, unknown>,
    ctx: PreviewToolContext,
  ) => Record<string, unknown> | Promise<Record<string, unknown>>
  /** How the call's input reached the app, shown beside it in the transcript. */
  delivery?: (args: Record<string, unknown>, result: ToolResult) => string | undefined
  /** What the device audit log records as the command. */
  audit: (args: Record<string, unknown>) => string
  errorReason: string
  noDevice: string
  unsupported: string
}

export const defaultDeviceToolDeps: DeviceToolDeps = {
  devices: resolveAvailableLocalExecDevices,
  isMember: isActiveTeamMember,
  owner: (ctx, deviceId) =>
    // Driving its screen or browser reaches what a shell does.
    requireDeviceUse(ctx.conversationOwnerUserId ?? ctx.userId, ctx.teamId, deviceId).then(
      (device) => device.userId,
      () => null,
    ),
  connect: (ctx, deviceId, ownerUserId, purpose, e2e) =>
    new DeviceRuntimeSocket(
      { userId: ownerUserId, actorId: ctx.userId, deviceId, teamId: ctx.teamId, purpose, e2e },
      { bus: tunnelBus(), presence: runtimePresenceStore() },
    ),
  approve: approveAppForComputerUse,
  publish: publishPreviewFrame,
  audit: recordDeviceExecAudit,
  timeoutMs: DEVICE_TOOL_TIMEOUT_MS,
}

/** Screenshots go to the model, not into the conversation's stored frames. */
function framesOutput(result: ToolResult, delivery: string | undefined): unknown {
  const content = result.content.map((part) =>
    part.type === 'image' ? { type: 'image', mimeType: part.mimeType } : part,
  )

  // The person sees whether the call stayed in the background or took over their screen.
  return delivery ? [...content, { type: 'delivery', mode: delivery }] : content
}

function dispatch(
  ctx: PreviewToolContext,
  socket: ReturnType<DeviceToolDeps['connect']>,
  call: Record<string, unknown>,
  deps: DeviceToolDeps,
): Promise<{ status: DeviceOutcome; result?: ToolResult; code?: number }> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (status: DeviceOutcome, result?: ToolResult, code?: number) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.close()
      resolve({ status, code, ...(result ? { result } : {}) })
    }
    const timer = setTimeout(() => {
      finish('timeout')
    }, deps.timeoutMs)

    socket.addEventListener('open', () => {
      socket.send(
        JSON.stringify({
          t: 'call',
          session: ctx.sessionId,
          // Background turns have no key; the App only needs it stable within one.
          turn: ctx.turnKey ?? ctx.sessionId,
          ...call,
        }),
      )
    })
    socket.addEventListener('close', ({ code }) => {
      finish('device_offline', undefined, code)
    })
    socket.addEventListener('message', (event) => {
      let message: DeviceMessage

      try {
        message = JSON.parse(String(event.data)) as DeviceMessage
      } catch {
        finish('error')

        return
      }
      if (message.t === 'result') {
        finish('ok', message.result)

        return
      }
      void deps
        .approve(ctx, message)
        .catch((error: unknown) => {
          logError('agent.local_cua.approval_failed', error, { session_id: ctx.sessionId })

          return false
        })
        .then((accept) => {
          if (!settled) socket.send(JSON.stringify({ t: 'elicit-reply', id: message.id, accept }))
        })
    })
    void socket.connect()
  })
}

/** The device this call may drive, or the error that explains why none. */
export async function resolveDevice(
  ctx: PreviewToolContext,
  tool: DeviceTool,
  requested: string | undefined,
  deps: DeviceToolDeps,
): Promise<string | ToolResult> {
  if (!(await assertConversationSendable(ctx.sessionId, ctx.userId, ctx.teamId)))
    return toolError('This conversation is no longer available.')
  const devices = await deps.devices(ctx)

  if (devices.length === 0) return toolError(tool.noDevice)
  // A page is opened for the user to see, so it defaults to their one screen, never a Box's.
  const screens =
    tool.purpose === 'browser' && !requested ? devices.filter((device) => !device.box) : []
  const deviceId = pickDevice(screens.length > 0 ? screens : devices, requested)

  if (!deviceId) {
    const problem = requested
      ? `Device ${requested} is not available`
      : 'Multiple devices are available'

    return toolError(`${problem}; pass device=<deviceId>, one of: ${describeDevices(devices)}.`)
  }
  if (!(await deps.isMember(ctx.userId, ctx.teamId)))
    return toolError('You are no longer a member of this team.')

  return deviceId
}

const given = (value: unknown) => (typeof value === 'string' ? value : undefined)

export function createDeviceToolHandler(
  ctx: PreviewToolContext,
  tool: DeviceTool,
  deps: DeviceToolDeps = defaultDeviceToolDeps,
) {
  return async (args: Record<string, unknown>): Promise<ToolResult> => {
    // What names the call and its computer stays readable; everything it says must be sealed.
    const { action: _action, tool: _tool, device: _device, label: _label, ...said } = args
    const refused = tool.invalid(args) ?? (await plaintextRefused(ctx.teamId, ...answerTexts(said)))

    if (refused) return toolError(refused)
    const deviceId = await resolveDevice(ctx, tool, given(args.device), deps)

    if (typeof deviceId !== 'string') return deviceId
    // Rechecked on every call: a revoked person loses the next action.
    const ownerUserId = await deps.owner(ctx, deviceId)

    if (!ownerUserId) return toolError('This device is not available to you.')

    const toolCallId = `nuphos-${randomUUID()}`
    const requestedAt = new Date()
    const call = given(args.call)
    const e2e = await encryptedTurn({ teamId: ctx.teamId, conversationId: ctx.sessionId, call })

    // An end-to-end encrypted team shows the runtime's own call instead, which its computer sealed.
    await deps
      .publish(
        ctx,
        e2e
          ? { type: TOOL_PRESENTATION_FRAME, owner: 'runtime', toolName: tool.name }
          : { type: 'tool-input-available', toolCallId, toolName: tool.name, input: args },
      )
      .catch(() => {})
    const intent = {
      operationId: toolCallId,
      ownerUserId,
      deviceId,
      actorUserId: ctx.userId,
      conversationOwnerUserId: ctx.conversationOwnerUserId ?? ctx.userId,
      origin: ctx.turnOrigin ?? ('user' as const),
      teamId: ctx.teamId,
      sessionId: ctx.sessionId,
      command: tool.audit(args),
      requestedAt,
    }

    await deps.audit({ ...intent, outcome: 'unknown', finishedAt: null })
    const socket = deps.connect(ctx, deviceId, ownerUserId, tool.purpose, e2e)
    const { status, result, code } = await dispatch(ctx, socket, await tool.frame(args, ctx), deps)

    await deps.audit({
      ...intent,
      dispatchedAt: requestedAt,
      finishedAt: new Date(),
      outcome: status,
      ...(result?.isError ? { reason: tool.errorReason } : {}),
    })
    const final =
      result ??
      toolError(
        status === 'timeout'
          ? `Timed out waiting for ${tool.label} on the device.`
          : e2e && code === UNSUPPORTED_CLOSE_CODE
            ? updateNuphos(deviceId)
            : tool.unsupported,
      )

    if (e2e) return final
    await deps
      .publish(
        ctx,
        final.isError
          ? {
              type: 'tool-output-error',
              toolCallId,
              errorText: final.content
                .map((part) => (part.type === 'text' ? part.text : ''))
                .join('\n'),
            }
          : {
              type: 'tool-output-available',
              toolCallId,
              output: framesOutput(final, tool.delivery?.(args, final)),
            },
      )
      .catch(() => {})

    return final
  }
}
