import type {
  AgentInstance,
  LocalAgentProvider,
  LocalAgentStatus,
  LocalRuntimeStatus,
} from './protocol'

export type ReportedHostAgent = LocalAgentStatus &
  Partial<AgentInstance> & {
    provider: LocalAgentProvider
  }

/** Every agent a host reports: its default agents alongside its added instances. */
export function statusAgents(status: LocalRuntimeStatus): ReportedHostAgent[] {
  return [
    ...(
      Object.entries(status.agents) as [LocalAgentProvider, LocalAgentStatus | undefined][]
    ).flatMap(([provider, agent]) => (agent ? [{ ...agent, provider }] : [])),
    ...(status.instances ?? []),
  ]
}
