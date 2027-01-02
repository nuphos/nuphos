import { config } from '@/config'
import { isLocalRuntimeId, parseLocalRuntimeId } from '@/lib/agent/devices/local-runtime/address'

import { listOwnLocalRuntimes, resolveLocalRuntimeEndpoint } from './local-runtime-catalog'
import { OPENAB_PROVIDERS, runtimeLabel } from './runtime-provider'
import { fetchRuntimeQuota } from './runtime-quota'
import { usedUp, withSharedQuota } from './runtime-quota-shape'
import { localRuntimeKind, runtimeGone } from './runtime-refusal'

import type { RuntimeInstance } from './runtime-instances'
import type { OpenAbProvider } from './runtime-provider'
import type { RuntimeQuota } from './runtime-quota'
import type { TeamRuntimeEndpoint } from './team-openab-runtime'

export function developmentRuntimeEndpoint(
  provider: OpenAbProvider,
  purpose: 'transport' | 'control' = 'transport',
): (TeamRuntimeEndpoint & { runtimeId: string }) | undefined {
  // Local development runs one Claude Code and one Codex runtime.
  if (provider !== 'claude-code' && provider !== 'codex') return undefined
  const endpoint =
    provider === 'codex'
      ? config.claudeCodePreview.codexDevelopmentRuntimeEndpoint
      : config.claudeCodePreview.developmentRuntimeEndpoint

  if (!endpoint) return undefined
  const authKey =
    purpose === 'control'
      ? provider === 'codex'
        ? config.claudeCodePreview.codexDevelopmentControlKey
        : config.claudeCodePreview.developmentControlKey
      : endpoint.authKey

  if (!authKey) throw new Error('Configure the development runtime operator credential')

  return { ...endpoint, authKey, provider, runtimeId: `development-${provider}` }
}

/** Local agents appear only for their owner; without a user, only the team's own agents. */
export async function listRuntimeInstances(
  teamId: string,
  userId?: string,
): Promise<RuntimeInstance[]> {
  const groups = OPENAB_PROVIDERS.map((provider) => {
    const development = developmentRuntimeEndpoint(provider)

    return development
      ? [
          {
            id: development.runtimeId,
            provider,
            label: `${runtimeLabel(provider)} (local development)`,
            status: 'active' as const,
            kind: 'development' as const,
            createdAt: '',
          },
        ]
      : []
  })

  return [...groups.flat(), ...(userId ? await listOwnLocalRuntimes(teamId, userId) : [])]
}

/**
 * The runtimes a list shows: not one its computer reports signed out, which is back once it is
 * signed in again. A sign-in the computer cannot tell (null) is not signed out. The one a
 * conversation runs on now stays though signed out.
 */
export function listedRuntimes(
  instances: RuntimeInstance[],
  currentRuntimeId?: string,
): RuntimeInstance[] {
  return instances.filter(
    (instance) => instance.local?.signedIn !== false || instance.id === currentRuntimeId,
  )
}

export async function requireRuntimeInstance(
  teamId: string,
  runtimeId: string,
  userId?: string,
): Promise<RuntimeInstance> {
  const instance = (await listRuntimeInstances(teamId, userId)).find(
    (candidate) => candidate.id === runtimeId,
  )

  if (!instance && userId && isLocalRuntimeId(runtimeId))
    await resolveLocalRuntimeEndpoint(teamId, runtimeId, userId, 'transport')
  if (!instance) {
    const ref = parseLocalRuntimeId(runtimeId)

    throw runtimeGone({
      reason: 'not_listed',
      teamId,
      runtimeId,
      kind: ref ? localRuntimeKind(ref) : 'remote',
    })
  }

  return instance
}

/** Usage for each instance, read by the agent that holds its own credential. */
export async function listRuntimeQuotas(instances: RuntimeInstance[]): Promise<RuntimeQuota[]> {
  const quotas = await Promise.all(instances.map((instance) => fetchRuntimeQuota(instance)))

  return withSharedQuota(quotas, instances)
}

/** When an agent that ran out of usage gets it back: the latest reset among its used-up windows. */
export async function usageResetsAt(
  teamId: string,
  userId: string,
  runtimeId: string,
  model?: string,
): Promise<string | undefined> {
  const instance = (await listRuntimeInstances(teamId, userId)).find(
    (entry) => entry.id === runtimeId,
  )
  const [quota] = instance ? await listRuntimeQuotas([instance]) : []

  return usedUp(quota, model)?.resetsAt
}
