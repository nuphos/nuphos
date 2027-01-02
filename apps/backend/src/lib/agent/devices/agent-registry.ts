import { statusAgents } from './local-runtime/status-agents'

import type {
  LocalAgentProvider,
  LocalRuntimeStatus,
  RemovableAgent,
} from './local-runtime/protocol'

/** An agent a computer once reported signed in. It stays listed, online or not,
 *  until it is removed; presence only says whether it is reachable right now. */
export type RegisteredAgent = {
  provider: LocalAgentProvider
  /** Absent for the computer's own default agent of that provider. */
  instanceId?: string
  /** The name a person gave it; a report only names an agent that joins without one. */
  label?: string
  /** What the computer last reported; kept while it is offline. */
  signedIn: boolean | null
  /** Joined from its host's inventory before it was ever seen signed in, so it has never signed
   *  out; it goes the first time it is. Absent for every agent before it, all seen signed in. */
  neverSignedIn?: true
}

/**
 * Who last signed one of a computer's agents in through Nuphos, one record per agent: its host
 * resets the agent before each sign-in, so it holds that account alone. The agent acts as it
 * for everyone who uses the computer, and whoever could reach the computer could reach the
 * account through it. So it ends when its signer can no longer use the computer in the team they
 * signed in from, or stopped managing it while signing in, and the host resets the agent, which
 * runs nothing until someone who manages the computer signs it in again. Someone else losing
 * access leaves it: the account is not theirs. See agent-sign-ins.
 */
export type AgentSignIn = {
  /** The agent's registryKey. */
  agent: string
  userId: string
  teamId: string
  at: Date
  endedAt?: Date
}

/** Who added an agent to a computer through Nuphos, and when; only those agents have one. The
 *  Custom ACP, which has no instance id, is `custom` here. */
export type AgentAddition = { instanceId: string; userId: string; at: Date }

export const registryKey = (agent: Pick<RegisteredAgent, 'provider' | 'instanceId'>) =>
  agent.instanceId ?? agent.provider

/**
 * An agent removed while its computer was offline. It leaves the workspace at once; the
 * computer deletes it, and this entry goes, the next time it reports in.
 */
export type PendingRemoval = {
  id: string
  agent: RemovableAgent
  /** Who removed it, and in which team: the removal the computer runs later is theirs. */
  actorId: string
  teamId: string
  at: Date
}

/**
 * A sign-in reset its computer could not run when it was asked for: offline, or a host too
 * old to reset. The computer runs it, and this entry goes, once it reports in able to.
 */
export type PendingReset = {
  id: string
  agent: RemovableAgent
  /** Who asked for it, and in which team, as for a removal. */
  actorId: string
  teamId: string
  at: Date
}

/** What a computer's record keeps about its agents. */
export type DeviceAgentRecords = {
  /** Agents this computer has ever had signed in. */
  agents?: RegisteredAgent[]
  /** Who added each of its added agents; absent for agents added before this was recorded. */
  addedAgents?: AgentAddition[]
  /** Who signed each agent in through Nuphos; absent for sign-ins made before this was recorded. */
  signIns?: AgentSignIn[]
  /** Agents removed while it was offline, until it deletes them. */
  removedAgents?: PendingRemoval[]
  /** Agents to sign out once it can; unlike a removal, the agent stays listed meanwhile. */
  pendingResets?: PendingReset[]
  /** Its host has reported an inventory (#6501); absent for a host from before it. */
  listsAgents?: true
}

/** Whether a report's agent is one that was removed while its computer was offline. */
export function isPendingRemoval(
  agent: Pick<RegisteredAgent, 'provider' | 'instanceId'>,
  removals: PendingRemoval[],
): boolean {
  return removals.some(({ agent: removed }) =>
    'instanceId' in removed
      ? removed.instanceId === agent.instanceId
      : !agent.instanceId && removed.provider === agent.provider,
  )
}

/** Whether a computer's record still has this agent. One leaves it when it is removed, so no
 *  report will bring it back. A host from before its inventory registers only what it saw
 *  signed in, so each agent of its own is kept. */
export function keepsAgent(
  agent: Pick<RegisteredAgent, 'provider' | 'instanceId'>,
  { agents = [], addedAgents = [], listsAgents }: DeviceAgentRecords,
): boolean {
  const key = registryKey(agent)

  return (
    (!agent.instanceId && !listsAgents) ||
    agents.some((entry) => registryKey(entry) === key) ||
    addedAgents.some((entry) => entry.instanceId === key)
  )
}

/** An agent as a report shows it now. Once registered, its name is the registry's alone:
 *  a report names only an agent that joins, so a cleared name stays cleared. */
export function withReport(
  known: RegisteredAgent | undefined,
  reported: RegisteredAgent,
): RegisteredAgent {
  if (!known) return reported
  const { label: _reported, ...rest } = reported

  return { ...known, ...rest }
}

/** What one status report says about each agent, pending sign-ins and missing CLIs excluded. */
export function reportedAgents(status: LocalRuntimeStatus | undefined): RegisteredAgent[] {
  if (!status) return []

  return statusAgents(status)
    .filter((agent) => agent.state !== 'pending' && agent.cli.installed)
    .map(({ provider, instanceId, label, cli }) => ({
      provider,
      ...(instanceId ? { instanceId } : {}),
      ...(label ? { label } : {}),
      signedIn: cli.loggedIn,
    }))
}

/** What a status report changes that is worth writing at once: the agents it registers, its
 *  own that it lists (one removed while it starts is in no other part), and any agent being added
 *  or installed, which streams and its sign-in find while it installs. */
export function reportedAgentsKey(status: LocalRuntimeStatus): string {
  return JSON.stringify([
    reportedAgents(status),
    status.agentInventory,
    statusAgents(status).map((agent) => [
      agent.instanceId ?? agent.provider,
      agent.state,
      agent.cli.installing,
    ]),
  ])
}

/** The agents a registry write signs out: signed out after it, but not before it. A report
 *  that could not tell (null) sits between, so true, null, false still counts once; an agent
 *  never seen signed in has nothing to sign out of. */
export function signedOutAgents(
  before: RegisteredAgent[],
  after: RegisteredAgent[],
): RegisteredAgent[] {
  const signedIn = new Set(
    before.filter((agent) => agent.signedIn !== false && !agent.neverSignedIn).map(registryKey),
  )

  return after.filter((agent) => agent.signedIn === false && signedIn.has(registryKey(agent)))
}

/** Notes an agent that joins before it is seen signed in, until it is. */
function withSignIn(known: RegisteredAgent | undefined, agent: RegisteredAgent): RegisteredAgent {
  if (agent.signedIn === true) {
    const { neverSignedIn: _seen, ...rest } = agent

    return rest
  }

  return known ? agent : { ...agent, neverSignedIn: true }
}

/** Registered agents get the latest report, but keep their name; an agent seen signed in
 *  for the first time joins, and so does any agent of its own a host with an inventory lists.
 *  Nothing leaves here. Returns null when nothing changed. */
export function mergeAgentRegistry(
  registered: RegisteredAgent[],
  reported: RegisteredAgent[],
  status?: LocalRuntimeStatus,
): RegisteredAgent[] | null {
  const inventory = status?.agentInventory
  const listsOwn = (agent: RegisteredAgent) =>
    !agent.instanceId && inventory?.includes(agent.provider)
  // A host with an inventory names every agent of its own it lists, so one it leaves out is gone.
  const listed = registered.filter((agent) => agent.instanceId || !inventory || listsOwn(agent))
  const merged = new Map(listed.map((agent) => [registryKey(agent), agent]))

  for (const agent of reported) {
    const key = registryKey(agent)
    const known = merged.get(key)

    // Kept signed in or not, so offline it waits for its computer rather than reading as removed.
    if (known || listsOwn(agent) || agent.signedIn === true)
      merged.set(key, withSignIn(known, withReport(known, agent)))
  }
  const next = [...merged.values()]

  return JSON.stringify(next) === JSON.stringify(registered) ? null : next
}

/** Names a registered agent; an empty label gives it back its default name.
 *  Returns null when no such agent is registered. */
export function renameRegisteredAgent(
  registered: RegisteredAgent[],
  key: string,
  label: string,
): RegisteredAgent[] | null {
  if (!registered.some((agent) => registryKey(agent) === key)) return null

  return registered.map((agent) => {
    if (registryKey(agent) !== key) return agent
    const { label: _previous, ...rest } = agent

    return label ? { ...rest, label } : rest
  })
}

/** Long enough for a create to reach the host after its addition was noted. */
export const ADDITION_GRACE_MS = 10 * 60_000

/**
 * The instances whose addition can go: neither registered nor on a report from a host that
 * lists its agents (pending ones too). A host may drop a pending agent itself, so this is what
 * keeps the bounded list for live agents. Empty when nothing is to go.
 */
export function goneAdditions(
  additions: AgentAddition[],
  registered: RegisteredAgent[],
  status: LocalRuntimeStatus | undefined,
  now = Date.now(),
): string[] {
  if (!status?.instances) return []
  const live = new Set([
    ...registered.map(registryKey),
    ...status.instances.map((instance) => instance.instanceId),
  ])

  return additions
    .filter((entry) => !live.has(entry.instanceId) && now - entry.at.getTime() >= ADDITION_GRACE_MS)
    .map((entry) => entry.instanceId)
}

/** The agents a registry write signs in again: signed out before it, signed in after. */
export function signedInAgents(
  before: RegisteredAgent[],
  after: RegisteredAgent[],
): RegisteredAgent[] {
  const signedOut = new Set(before.filter((agent) => agent.signedIn === false).map(registryKey))

  return after.filter((agent) => agent.signedIn === true && signedOut.has(registryKey(agent)))
}
