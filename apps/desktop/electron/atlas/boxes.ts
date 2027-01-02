import { signedIn, stillCurrent } from '../account-request.ts'
import { desktopPath } from '../runtime-desktop-path.ts'

import { call } from './client.ts'
import { buildAtlasError } from './error.ts'

import type {
  AgentDevice,
  AgentDeviceList,
  AgentDeviceListOptions,
  BillingSummary,
  BoxAccess,
  BoxPlan,
  BoxSize,
  BoxUsage,
  BoxUsageHistory,
  DeviceAgentInstance,
  InstaboxAccount,
  LocalAgentProvider,
  TeamComputer,
} from '../../src/api/device-types.ts'

// Boxes belong to a team: every Box route is scoped to the page's team.
const deviceRoute = (deviceId: string, teamId: string) =>
  `/agent/devices/${encodeURIComponent(deviceId)}?teamId=${encodeURIComponent(teamId)}`
const deviceAction = (deviceId: string, action: string, teamId: string) =>
  `/agent/devices/${encodeURIComponent(deviceId)}/${action}?teamId=${encodeURIComponent(teamId)}`

function listQuery(metrics: boolean, teamId: string | undefined): string {
  const query = new URLSearchParams()

  if (metrics) query.set('metrics', 'true')
  if (teamId) query.set('teamId', teamId)

  return query.size ? `?${query.toString()}` : ''
}

export function listAgentDevices(options?: AgentDeviceListOptions): Promise<AgentDeviceList> {
  return call('GET', `/agent/devices${listQuery(options?.metrics === true, options?.teamId)}`)
}
export function createBox(
  label?: string,
  teamId?: string,
  vcpus?: number,
  access?: BoxAccess,
  instaboxAccountId?: string,
): Promise<AgentDevice> {
  return call(
    'POST',
    '/agent/devices',
    {
      ...(label ? { label } : {}),
      ...(teamId ? { teamId } : {}),
      ...(vcpus ? { vcpus } : {}),
      ...(access ? { access } : {}),
      ...(instaboxAccountId ? { instaboxAccountId } : {}),
    },
    // As long as the proxy in front of the backend waits: the create reads instabox, then waits
    // up to 10 s for it to accept or refuse the order. Giving up sooner could hide a Box it made.
    { retry: false, timeoutMs: 60_000 },
  )
}

// A team's own instabox accounts, which bill the Boxes made on them.
const instabox = (teamId: string, accountId?: string) => {
  const base = `/teams/${encodeURIComponent(teamId)}/instabox-accounts`

  return accountId ? `${base}/${encodeURIComponent(accountId)}` : base
}

export async function listInstaboxAccounts(teamId: string): Promise<InstaboxAccount[]> {
  return (await call<{ accounts: InstaboxAccount[] }>('GET', instabox(teamId))).accounts
}
export function bindInstaboxAccount(
  teamId: string,
  label: string,
  apiKey: string,
): Promise<InstaboxAccount> {
  return call('POST', instabox(teamId), { label, apiKey }, { retry: false })
}
export async function unbindInstaboxAccount(teamId: string, accountId: string): Promise<void> {
  await call<void>('DELETE', instabox(teamId, accountId), undefined, { retry: false })
}
/** A new API key for the same account, so its computers stay on it. */
export async function replaceInstaboxKey(
  teamId: string,
  accountId: string,
  apiKey: string,
): Promise<void> {
  await call<void>('PUT', `${instabox(teamId, accountId)}/key`, { apiKey }, { retry: false })
}
/** The sizes a Box on this account can have, smallest first. */
export async function instaboxAccountSizes(teamId: string, accountId: string) {
  return (await call<{ sizes: BoxSize[] }>('GET', instabox(teamId, accountId))).sizes
}
/** Add another agent on a device: the Box records it pending and answers at once; it exists once signed in.
 *  Without a label it takes its provider's name. */
export function createDeviceAgent(
  deviceId: string,
  teamId: string,
  provider: LocalAgentProvider,
  label?: string,
): Promise<DeviceAgentInstance> {
  return call(
    'POST',
    `/agent/devices/${encodeURIComponent(deviceId)}/agents`,
    { teamId, provider, ...(label ? { label } : {}) },
    { retry: false },
  )
}
/** Drop an added agent and its sign-in. The Box first lets a still-starting one finish starting. */
export function removeDeviceAgent(
  deviceId: string,
  teamId: string,
  instanceId: string,
  /** The computer is offline: the agent leaves now and the computer deletes it later. */
  offline = false,
): Promise<void> {
  return call(
    'DELETE',
    `/agent/devices/${encodeURIComponent(deviceId)}/agents/${encodeURIComponent(instanceId)}?teamId=${encodeURIComponent(teamId)}${offline ? '&force=true' : ''}`,
    undefined,
    { retry: false, timeoutMs: 50_000 },
  )
}
export function pauseBox(deviceId: string, teamId: string): Promise<AgentDevice> {
  return call('POST', deviceAction(deviceId, 'pause', teamId), undefined, { retry: false })
}
export function resumeBox(deviceId: string, teamId: string): Promise<AgentDevice> {
  return call('POST', deviceAction(deviceId, 'resume', teamId), undefined, { retry: false })
}
/** `agent` is an added agent's instance id, or the provider for the computer's own. An
 *  empty label gives it back its default name. */
export function renameDeviceAgent(
  deviceId: string,
  teamId: string,
  agent: string,
  label: string,
): Promise<{ ok: true }> {
  return call(
    'PATCH',
    `/agent/devices/${encodeURIComponent(deviceId)}/agents/${encodeURIComponent(agent)}`,
    { teamId, label },
    { retry: false },
  )
}
export function setBoxAccess(
  deviceId: string,
  teamId: string,
  access: { everyone: boolean; userIds: string[] },
): Promise<unknown> {
  return call('PUT', deviceAction(deviceId, 'box/access', teamId), access, { retry: false })
}
export function renameBox(deviceId: string, teamId: string, label: string): Promise<{ ok: true }> {
  return call('PATCH', deviceRoute(deviceId, teamId), { label }, { retry: false })
}
/** Has the conversation's Box hold a desktop for it, or with `runtime/<id>` a computer its own screen. */
export async function openSessionDesktop(
  teamId: string,
  sessionId: string,
): Promise<{ display: number }> {
  return call(
    'POST',
    `/teams/${encodeURIComponent(teamId)}/runtime-desktop/${desktopPath(sessionId)}`,
    undefined,
    { retry: false },
  )
}
export function boxJoinToken(): Promise<{
  token: string
  expiresAt: string
  apiUrl: string | null
}> {
  return call('POST', '/agent/devices/join-tokens', { expiresInSec: 3600 }, { retry: false })
}
/** Restarts the caller's other computer into the Nuphos Desktop update it downloaded. */
export function updateDeviceApp(deviceId: string, teamId: string): Promise<{ version: string }> {
  return call(
    'POST',
    `/teams/${encodeURIComponent(teamId)}/computers/${encodeURIComponent(deviceId)}/app-update`,
    undefined,
    { retry: false },
  )
}

/** Frees a Box's disk of the caches its tools rebuild; whoever manages it may ask. */
export function clearBoxCaches(deviceId: string, teamId: string): Promise<{ ok: true }> {
  return call(
    'POST',
    `/teams/${encodeURIComponent(teamId)}/computers/${encodeURIComponent(deviceId)}/clear-caches`,
    undefined,
    { retry: false },
  )
}

/** Removes a computer, online or not. A machine Nuphos made goes with it; `machineLeft` when the
 *  provider could not stop it, so it may still run. */
export function removeDevice(
  deviceId: string,
  teamId: string,
): Promise<{ ok: true; machineLeft?: true }> {
  return call('DELETE', deviceRoute(deviceId, teamId), undefined, { retry: false })
}

const teamComputers = (teamId: string) => `/teams/${encodeURIComponent(teamId)}/computers`

/** Every computer in the team, for its administrators. */
export async function listTeamComputers(teamId: string): Promise<TeamComputer[]> {
  return (await call<{ computers: TeamComputer[] }>('GET', teamComputers(teamId))).computers
}

/** Takes a member's own computer out of the team; it stays with its owner. */
export function removeTeamComputer(
  teamId: string,
  ownerUserId: string,
  deviceId: string,
): Promise<void> {
  return call(
    'DELETE',
    `${teamComputers(teamId)}/${encodeURIComponent(ownerUserId)}/${encodeURIComponent(deviceId)}`,
    undefined,
    { retry: false },
  )
}

export function getBoxUsage(teamId: string): Promise<BoxUsage> {
  return call('GET', `/teams/${encodeURIComponent(teamId)}/computer-usage`)
}

export function getBoxUsageHistory(
  teamId: string,
  range: '1d' | '7d' | '30d',
): Promise<BoxUsageHistory> {
  return call('GET', `/teams/${encodeURIComponent(teamId)}/computer-usage/history?range=${range}`)
}

/** What the billing service's errors (`{ error }` only) mean to the user. */
const BILLING_ERRORS: Record<string, string> = {
  checkout_in_progress: 'A checkout for this team is already in progress; try again shortly',
  forbidden: 'Only team administrators can manage billing',
  no_customer: 'Choose a plan first',
}

/**
 * Calls the billing service, a separate origin whose CORS takes only Authorization
 * and Content-Type, hence a plain fetch. Answers the error code instead of throwing it.
 */
async function billing(teamId: string, method: 'GET' | 'POST', page: string, body?: unknown) {
  // One account throughout: the billing URL and the token it is sent with.
  const account = await signedIn()
  const { billingUrl } = await getBoxUsage(teamId)

  stillCurrent(account)
  if (!billingUrl) throw new Error('This deployment has no billing service')
  const response = await fetch(`${billingUrl}/teams/${encodeURIComponent(teamId)}/${page}`, {
    method,
    signal: account.signal,
    headers: {
      Authorization: `Bearer ${account.token}`,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const json = (await response.json().catch(() => ({}))) as { error?: string }

  return response.ok
    ? { ok: true as const, value: json as unknown }
    : { ok: false as const, error: json.error ?? `billing_${String(response.status)}` }
}

function billingError(error: string): Error {
  return buildAtlasError(BILLING_ERRORS[error] ?? `Billing answered ${error}`, error)
}

/** Checkout for a `vcpus` plan, or the portal without one or for a team that already has one. */
export async function boxBillingPage(teamId: string, vcpus?: number): Promise<{ url: string }> {
  let page =
    vcpus === undefined
      ? await billing(teamId, 'POST', 'portal')
      : await billing(teamId, 'POST', 'checkout', {
          plan: `nuphos_box_${String(vcpus)}vcpu_monthly`,
        })

  if (!page.ok && page.error === 'already_subscribed')
    page = await billing(teamId, 'POST', 'portal')
  if (!page.ok) throw billingError(page.error)

  return page.value as { url: string }
}

/** What the billing service sells, its texts in `lang`; nothing on a deployment without one. */
export async function boxPlans(teamId: string, lang: string): Promise<BoxPlan[]> {
  const { signal } = await signedIn()
  const { billingUrl } = await getBoxUsage(teamId)

  if (!billingUrl) return []
  const response = await fetch(`${billingUrl}/plans?lang=${encodeURIComponent(lang)}`, { signal })

  if (!response.ok) throw billingError(`billing_${String(response.status)}`)

  return ((await response.json()) as { plans: BoxPlan[] }).plans
}

export async function boxBillingSummary(teamId: string): Promise<BillingSummary> {
  const summary = await billing(teamId, 'GET', 'subscription')

  if (!summary.ok) throw billingError(summary.error)

  return summary.value as BillingSummary
}
