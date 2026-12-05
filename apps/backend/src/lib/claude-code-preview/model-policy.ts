import { AppError } from '@/lib/errors'
import { getTeamBlockedCodexModels } from '@/lib/identity/agent-runtime'

import type { RuntimeModelCatalog } from './runtime-models'

/** The models a team's admins keep from its members; only Codex has such a list. */
export async function blockedModels(teamId: string, provider?: string): Promise<string[]> {
  return provider === 'codex' ? await getTeamBlockedCodexModels(teamId) : []
}

export function withoutBlockedModels(
  catalog: RuntimeModelCatalog,
  blocked: string[],
): RuntimeModelCatalog {
  if (!blocked.length) return catalog
  const models = catalog.models.filter((model) => !blocked.includes(model.id))
  const fallback = models[0]?.id
  const controls =
    catalog.controls?.modelId && blocked.includes(catalog.controls.modelId)
      ? { ...catalog.controls, modelId: fallback }
      : catalog.controls

  return { ...catalog, models, ...(controls ? { controls } : {}) }
}

/** Refuses a blocked model, or the runtime's own default when no model was picked. */
export async function assertModelAllowed(
  teamId: string,
  provider: string | undefined,
  model: string | undefined,
  runtimeDefault?: () => Promise<string | undefined>,
): Promise<void> {
  const blocked = await blockedModels(teamId, provider)

  if (!blocked.length) return
  const used = model ?? (await runtimeDefault?.())

  if (used && blocked.includes(used))
    throw new AppError(
      403,
      'model_blocked',
      `Your team's admins have blocked ${used}. Pick another model.`,
    )
}
