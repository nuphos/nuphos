import { sealSettings } from '../vault/conversation.ts'
import { noteAnswer } from '../vault/device-settings.ts'

import { call } from './client.ts'

import type { OpenAbRuntimeStatus } from './claude-code'
import type { SessionConfigPick, SessionConfigState } from '../../src/api/session-config-types'
import type {
  RuntimeInstance,
  RuntimeLoginStatus,
  RuntimeMetrics,
  RuntimeQuotaHistoryRange,
  RuntimeQuotaHistorySeries,
  RuntimeQuota,
  UpdateRuntimeInput,
} from '../../src/types/runtime'

function path(teamId: string, runtimeId?: string): string {
  const base = `/teams/${encodeURIComponent(teamId)}/agent-runtimes`

  return runtimeId ? `${base}/${encodeURIComponent(runtimeId)}` : base
}

/** A refused sign-in reads signed out here. The backend leaves `signedIn` as the computer
 *  reports it, so that nothing there stops the turn that would clear the refusal. */
export function refusedAsSignedOut(instance: RuntimeInstance): RuntimeInstance {
  return instance.local?.signInRefused
    ? { ...instance, local: { ...instance.local, signedIn: false } }
    : instance
}

export async function listRuntimeInstances(teamId: string): Promise<RuntimeInstance[]> {
  const { runtimes } = await call<{ runtimes: RuntimeInstance[] }>('GET', path(teamId))

  return runtimes.map(refusedAsSignedOut)
}
export function updateRuntimeInstance(
  teamId: string,
  runtimeId: string,
  input: UpdateRuntimeInput,
): Promise<RuntimeInstance> {
  return call('PATCH', path(teamId, runtimeId), input, { retry: false })
}
export function removeRuntimeInstance(teamId: string, runtimeId: string): Promise<void> {
  return call('DELETE', path(teamId, runtimeId), undefined, { retry: false })
}
export function getRuntimeInstanceStatus(
  teamId: string,
  runtimeId: string,
  wake = false,
): Promise<OpenAbRuntimeStatus> {
  return call('GET', `${path(teamId, runtimeId)}/status${wake ? '?wake=1' : ''}`)
}
export function getRuntimeInstanceMetrics(
  teamId: string,
  runtimeId: string,
  hours: number,
): Promise<RuntimeMetrics> {
  return call('GET', `${path(teamId, runtimeId)}/metrics?hours=${String(hours)}`)
}
export async function getRuntimeQuotaHistory(
  teamId: string,
  range: RuntimeQuotaHistoryRange,
): Promise<RuntimeQuotaHistorySeries[]> {
  return (
    await call<{ series: RuntimeQuotaHistorySeries[] }>(
      'GET',
      `${path(teamId)}/quota/history?range=${range}`,
    )
  ).series
}
export async function listRuntimeQuotas(teamId: string): Promise<RuntimeQuota[]> {
  return (await call<{ quotas: RuntimeQuota[] }>('GET', `${path(teamId)}/quota`)).quotas
}

export function startRuntimeLogin(teamId: string, runtimeId: string): Promise<RuntimeLoginStatus> {
  return call('POST', `${path(teamId, runtimeId)}/login`, undefined, { retry: false })
}
export function getRuntimeLogin(teamId: string, runtimeId: string): Promise<RuntimeLoginStatus> {
  return call('GET', `${path(teamId, runtimeId)}/login`)
}
export function cancelRuntimeLogin(
  teamId: string,
  runtimeId: string,
  attemptId: string,
): Promise<void> {
  return call('DELETE', `${path(teamId, runtimeId)}/login`, { attemptId }, { retry: false })
}
export async function submitRuntimeLoginCode(
  teamId: string,
  runtimeId: string,
  attemptId: string,
  code: string,
): Promise<RuntimeLoginStatus> {
  // `local_<owner>_<device>[_<provider>[_<instance>]]`; without a provider it is Claude Code.
  const [, , deviceId = '', provider = 'claude-code', added = provider] = runtimeId.split('_')
  const answer = await sealSettings(teamId, deviceId, 'answerSignIn', added, { code })

  if ('code' in answer) noteAnswer(deviceId, added, code)

  return call(
    'POST',
    `${path(teamId, runtimeId)}/login/code`,
    { ...answer, attemptId },
    { retry: false },
  )
}

export function getRuntimeModelConfig(
  teamId: string,
  runtimeId: string,
  pick: SessionConfigPick,
): Promise<SessionConfigState> {
  const query = new URLSearchParams(
    Object.entries(pick).filter((entry): entry is [string, string] => Boolean(entry[1])),
  ).toString()
  const suffix = query ? `?${query}` : ''

  return call('GET', `${path(teamId, runtimeId)}/model-config${suffix}`, undefined, {
    retry: false,
    timeoutMs: 60_000,
  })
}

/** Updates the computer's Nuphos, or only the agent CLI `target` names. */
export function requestRuntimeUpdate(
  teamId: string,
  runtimeId: string,
  target?: string,
): Promise<unknown> {
  return call('POST', `${path(teamId, runtimeId)}/update`, target ? { target } : undefined, {
    retry: false,
  })
}

export function readRuntimeFile(
  teamId: string,
  runtimeId: string,
  sessionId: string,
  filePath: string,
): Promise<{ name: string; size: number; data: string }> {
  const query = new URLSearchParams({ sessionId, path: filePath })

  return call('GET', `${path(teamId, runtimeId)}/files/content?${query.toString()}`, undefined, {
    retry: false,
    timeoutMs: 20_000,
  })
}

// Moves a file too large for the inline read through the transfer store and
// returns a presigned URL; the agent uploads it first, so this can take a while.
export function transferRuntimeFile(
  teamId: string,
  runtimeId: string,
  sessionId: string,
  filePath: string,
  maxBytes?: number,
): Promise<{ groupId: string; fileId: string; fileName: string; size: number; url: string }> {
  return call(
    'POST',
    `${path(teamId, runtimeId)}/files/transfer`,
    { sessionId, path: filePath, ...(maxBytes === undefined ? {} : { maxBytes }) },
    { retry: false, timeoutMs: 130_000 },
  )
}

export function listRuntimeFiles(
  teamId: string,
  runtimeId: string,
  sessionId: string,
  filePath: string,
): Promise<{ entries: { name: string; kind: 'directory' | 'file' }[]; truncated: boolean }> {
  const query = new URLSearchParams({ sessionId, path: filePath })

  return call('GET', `${path(teamId, runtimeId)}/files?${query.toString()}`, undefined, {
    retry: false,
    timeoutMs: 20_000,
  })
}
