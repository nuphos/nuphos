import { randomInt } from 'node:crypto'

import { controlRegistry } from '@/lib/claude-code-preview/agent-chat-registry'
import {
  listOwnLocalRuntimes,
  resolveLocalRuntimeEndpoint,
} from '@/lib/claude-code-preview/local-runtime-catalog'
import { RuntimeCapabilityError } from '@/lib/claude-code-preview/team-openab-runtime'
import { logEvent } from '@/lib/observability'

import { PanelExecError } from './errors'

import type { OpenAbAcpClient } from '@/lib/claude-code-preview/openab-acp-client'
import type { TeamRuntimeEndpoint } from '@/lib/claude-code-preview/team-openab-runtime'

export const PANEL_JOB = 'panel'

/** `userId` is the panel's execution principal: the computers it may use are its candidates. */
export type PanelRuntimeContext = { teamId: string; panelId: string; userId: string }

/** Orders a team's usable runtimes by preference; the first reachable one that
 *  can run the panel job wins. */
export type PanelRuntimeStrategy = (
  candidates: readonly TeamRuntimeEndpoint[],
  context: PanelRuntimeContext,
) => TeamRuntimeEndpoint[]

export const randomRuntimeOrder: PanelRuntimeStrategy = (candidates) => {
  const order = [...candidates]

  for (let i = order.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    const swap = order[i]!

    order[i] = order[j]!
    order[j] = swap
  }

  return order
}

export type PanelRuntimeClient = Pick<OpenAbAcpClient, 'runJob'> & {
  supportsRuntimeJob: (job: string) => boolean
}

export type PanelRuntime = {
  endpoint: TeamRuntimeEndpoint
  client: PanelRuntimeClient
}

export type PanelRuntimeDeps = {
  listEndpoints: (teamId: string, userId: string) => Promise<TeamRuntimeEndpoint[]>
  acquire: (teamId: string, endpoint: TeamRuntimeEndpoint) => Promise<PanelRuntimeClient>
}

/** The online agents on this person's own computers and the team's computers Nuphos made. A
 *  teammate's computer shared with them is not dialled: panels run as their author. */
export async function panelEndpoints(
  teamId: string,
  userId: string,
  list = listOwnLocalRuntimes,
  resolve = resolveLocalRuntimeEndpoint,
): Promise<TeamRuntimeEndpoint[]> {
  const agents = (await list(teamId, userId)).filter(({ local }) => !local.shared && local.online)
  const endpoints = await Promise.all(
    agents.map(({ id }) => resolve(teamId, id, userId, 'control').catch(() => null)),
  )

  return endpoints.filter((endpoint) => endpoint !== null)
}

const defaultDeps: PanelRuntimeDeps = {
  listEndpoints: panelEndpoints,
  acquire: async (teamId, endpoint) => {
    const client = await controlRegistry.acquire(teamId, endpoint)

    return {
      runJob: (request, callTimeoutMs) => client.runJob(request, callTimeoutMs),
      supportsRuntimeJob: (job) => controlRegistry.runtimeJobs(teamId, endpoint).includes(job),
    }
  },
}

/** Say which computers can run it (#4168). */
export const NO_RUNTIME_MESSAGE =
  "No computer that can run this panel is online. Its author's own computers and the team's computers from Nuphos can. Bring one online, then refresh."
export const UNREACHABLE_RUNTIME_MESSAGE =
  "None of this team's runtimes could be reached. Check that a runtime is online in Settings → Computers, then refresh."
export const PARTLY_UNREACHABLE_RUNTIME_MESSAGE =
  "Some of this team's runtimes could not be reached, and the reachable ones run a version that cannot run dashboard panels. Bring a runtime online or update one to the latest version in Settings → Computers, then refresh."
export const OUTDATED_RUNTIME_MESSAGE =
  "This team's runtimes run a version that cannot run dashboard panels. Update a runtime to the latest version in Settings → Computers, then refresh."
export const WINDOWS_RUNTIME_MESSAGE =
  "Windows computers can't run dashboard panels or Board runners yet. Bring a macOS or Linux computer, or a computer from Nuphos, online in Settings → Computers, then refresh."

export async function selectPanelRuntime(
  context: PanelRuntimeContext,
  strategy: PanelRuntimeStrategy = randomRuntimeOrder,
  deps: PanelRuntimeDeps = defaultDeps,
): Promise<PanelRuntime> {
  const candidates = await deps.listEndpoints(context.teamId, context.userId)

  if (candidates.length === 0) throw new PanelExecError('no_runtime', NO_RUNTIME_MESSAGE)
  let unreachable = 0
  let windows = 0

  for (const endpoint of strategy(candidates, context)) {
    let reason: string
    let reached = true

    try {
      const client = await deps.acquire(context.teamId, endpoint)

      if (client.supportsRuntimeJob(PANEL_JOB)) return { endpoint, client }
      reason = `runtime does not advertise the ${PANEL_JOB} job`
    } catch (err) {
      if (!(err instanceof RuntimeCapabilityError)) {
        reached = false
        unreachable++
      }
      reason = err instanceof Error ? err.message : String(err)
    }
    if (reached && endpoint.local?.windows) windows++
    logEvent('warn', 'dashboard.panel.runtime_unusable', {
      team_id: context.teamId,
      runtime_id: endpoint.runtimeId ?? null,
      reason,
    })
  }

  // Every computer that answered runs Windows, so no update can help.
  if (windows > 0 && windows + unreachable === candidates.length)
    throw new PanelExecError('runtime_outdated', WINDOWS_RUNTIME_MESSAGE, false, 'warn')
  if (unreachable === 0) throw new PanelExecError('runtime_outdated', OUTDATED_RUNTIME_MESSAGE)
  throw new PanelExecError(
    'runtime_unavailable',
    unreachable === candidates.length
      ? UNREACHABLE_RUNTIME_MESSAGE
      : PARTLY_UNREACHABLE_RUNTIME_MESSAGE,
  )
}
