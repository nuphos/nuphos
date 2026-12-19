// `local_exec` needs to know, per conversation, which devices are currently
// selected AND online AND opted in — that set changes turn to turn (a device
// can go offline mid-conversation), so it's resolved fresh on every MCP
// tools-list/call rather than baked into a static module like the other
// local tools. It is relayed to the owner's device, so unlike those tools it
// does not depend on the sending client's `localTools` capability.
import { wakeBox } from '@/lib/agent/devices/box-instabox'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { requireDeviceUse } from '@/lib/agent/devices/manage-access'
import { createLocalDownloadTool } from '@/lib/agent/tools-skilled/local-download'
import { createLocalTerminalTool } from '@/lib/agent/tools-skilled/local-terminal'
import { createLocalExecTool } from '@/lib/agent/tools-skilled/local-tools'
import { createLocalUploadTool } from '@/lib/agent/tools-skilled/local-upload'
import { createVaultTools } from '@/lib/agent/tools-skilled/local-vault'
import { getAgentCredentialOptions } from '@/routes/agent/credential-options'
import { getAgentCredentialAccess } from '@/routes/agent-sessions/shared'

import { toolModuleFromAiSdkTools } from './ai-sdk-adapter'
import { approvedFirst } from './local-cua-approval'

import type { PreviewToolContext, PreviewToolModule } from '../preview-tool-context'
import type { ShellPurpose } from '@/lib/agent/devices/manage-access'
import type {
  LocalExecDevice,
  UnavailableDevice,
  UnavailableReason,
} from '@/lib/agent/tools-skilled/local-tools'
import type { AgentRef } from '@/lib/agents/identity'

/** `box`: a Nuphos computer, whose screen nobody sits at. */
export type AvailableDevice = LocalExecDevice & { box?: boolean }

/** Only computers the conversation's owner may open this shell on are offered. */
export async function resolveAvailableLocalExecDevices(
  ctx: PreviewToolContext,
  purpose: ShellPurpose = 'exec',
): Promise<AvailableDevice[]> {
  return (await resolveLocalExecDevices(ctx, purpose)).available
}

/** The selected computers this shell can open on, and why each other one cannot. */
export async function resolveLocalExecDevices(
  ctx: PreviewToolContext,
  purpose: ShellPurpose = 'exec',
): Promise<{ available: AvailableDevice[]; unavailable: UnavailableDevice[] }> {
  const userId = ctx.conversationOwnerUserId ?? ctx.userId
  const agent: AgentRef = {
    userId,
    sessionId: ctx.sessionId,
    ...(ctx.conversationOwnerUserId
      ? { conversationOwnerUserId: ctx.conversationOwnerUserId }
      : {}),
  }
  const [access, options] = await Promise.all([
    getAgentCredentialAccess(agent, ctx.teamId),
    getAgentCredentialOptions(ctx.teamId, userId),
  ])
  const listed = new Set(options.devices.map((device) => device.deviceId))
  // A selected computer no longer listed was removed or unshared since it was selected.
  const gone = access.deviceIds
    .filter((deviceId) => !listed.has(deviceId))
    .map((deviceId): UnavailableDevice => ({ deviceId, reason: 'not_shared' }))
  const selected = new Set(access.deviceIds)

  // Sharing delegates this conversation's selected devices, not computer-wide access.
  const devices = await Promise.all(
    options.devices
      .filter((device) => selected.has(device.deviceId))
      .map(async (device): Promise<AvailableDevice | UnavailableDevice> => {
        const unavailable = (reason: UnavailableReason): UnavailableDevice => ({
          deviceId: device.deviceId,
          label: device.label,
          reason,
        })
        // A device removed or unshared since the list was read is not offered, and says so.
        const target = await requireDeviceUse(userId, ctx.teamId, device.deviceId).catch(() => null)

        if (!target) return unavailable('not_shared')
        // Checked before presence: a listed computer with local exec off is never `available`.
        if (!target.allowLocalExec) return unavailable('local_exec_off')
        if (!device.available && !device.box?.ready) return unavailable('offline')
        // Only a computer whose runtime can open a terminal is offered one; a Box's cannot.
        if (purpose === 'terminal') {
          const presence = await runtimePresenceStore().get(target.userId, device.deviceId)

          if (presence?.status?.localTerminal !== true) return unavailable('no_terminal')
        }

        return {
          deviceId: device.deviceId,
          label: device.label,
          ownerUserId: target.userId,
          ...(device.box ? { box: true } : {}),
          ...(!device.available
            ? {
                wake: async () => {
                  const current = await requireDeviceUse(userId, ctx.teamId, device.deviceId)

                  return current.allowLocalExec && wakeBox(current.userId, current.deviceId)
                },
              }
            : {}),
        }
      }),
  )

  return {
    available: devices.filter((device): device is AvailableDevice => !('reason' in device)),
    unavailable: [
      ...devices.filter((device): device is UnavailableDevice => 'reason' in device),
      ...gone,
    ],
  }
}

export async function localExecToolModule(ctx: PreviewToolContext): Promise<PreviewToolModule> {
  // A terminal may open where commands may not: on a Box its owner lets users open one on.
  const [shell, terminal] = await Promise.all([
    resolveLocalExecDevices(ctx),
    resolveLocalExecDevices(ctx, 'terminal'),
  ])
  const devices = shell.available
  const terminals = terminal.available
  const turn = {
    userId: ctx.userId,
    conversationOwnerUserId: ctx.conversationOwnerUserId,
    teamId: ctx.teamId,
    sessionId: ctx.sessionId,
    origin: ctx.turnOrigin ?? 'user',
  }

  const module = toolModuleFromAiSdkTools({
    local_upload: createLocalUploadTool(devices, turn),
    local_download: createLocalDownloadTool(devices, turn),
    local_terminal: createLocalTerminalTool(terminals, {
      ...turn,
      unavailable: terminal.unavailable,
    }),
    local_exec: createLocalExecTool(devices, {
      userId: ctx.userId,
      ...(ctx.conversationOwnerUserId
        ? { conversationOwnerUserId: ctx.conversationOwnerUserId }
        : {}),
      teamId: ctx.teamId,
      sessionId: ctx.sessionId,
      origin: ctx.turnOrigin ?? 'user',
      unavailable: shell.unavailable,
    }),
    ...createVaultTools(devices, turn),
  })

  // What these run or read on a computer is approved first wherever the runtime does not ask.
  return approvedFirst(module, [
    'local_upload',
    'local_download',
    'local_terminal',
    'local_exec',
    'vault_get',
  ])
}
