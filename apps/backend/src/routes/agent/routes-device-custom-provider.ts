import { z } from 'zod'

import {
  checkLocalCustomProvider,
  readLocalCustomProvider,
  setLocalCustomProvider,
} from '@/lib/agent/devices/local-runtime/custom-provider'
import { LOCAL_AGENT_PROVIDERS } from '@/lib/agent/devices/local-runtime/protocol'
import { AppError } from '@/lib/errors'
import { zv } from '@/lib/validate'

import { assertSealedSettings } from './device-settings-sealed'

import type { HostDevice } from './device-agent-host'
import type { RemovableAgent } from '@/lib/agent/devices/local-runtime/protocol'
import type { AuthVariables } from '@/middleware/auth'
import type { Router } from '@/routes/registry/router'
import type { Context } from 'hono'

type Ctx = Context<{ Variables: AuthVariables }>

// The computer checks the URL, models and key, as it does for its own settings.
const providerSchema = z.object({
  teamId: z.string().trim().min(1).max(64).optional(),
  type: z.literal('azure').optional(),
  baseUrl: z.string(),
  models: z.array(z.string()),
  apiKey: z.string().optional(),
})

/** One request to a computer holds 16,384 characters, its method and agent included. */
const MAX_PROVIDER_CHARS = 16_000

/** In an end-to-end encrypted team the sender's device seals it all for the computer. */
const sentSchema = z.union([
  providerSchema.pick({ teamId: true }).extend({ sealed: z.string() }),
  providerSchema,
])

export const customProviderDeps = {
  readCustomProvider: readLocalCustomProvider,
  setCustomProvider: setLocalCustomProvider,
  checkCustomProvider: checkLocalCustomProvider,
  assertSealed: assertSealedSettings,
}

export type CustomProviderDeps = typeof customProviderDeps

/**
 * Giving an agent on a computer a model provider of the user's own. The computer keeps the
 * provider and its key; the key only passes through here on its way.
 */
export function customProviderRoutes(
  routes: Router<'/agent', { Variables: AuthVariables }>,
  deps: CustomProviderDeps & {
    hostDevice: (c: Ctx, level: 'use', candidate?: string) => Promise<HostDevice>
  },
) {
  const unavailable = () =>
    new AppError(
      409,
      'custom_provider_unavailable',
      'This runtime’s custom provider can’t be set from here. Update Nuphos Desktop on its computer, or set it there.',
    )

  /** `:agent` is an added agent's instance id, or the provider for the computer's own. */
  const agentOn = async (c: Ctx, candidate?: string) => {
    const id = c.req.param('agent') ?? ''
    const { target, presence } = await deps
      .hostDevice(c, 'use', candidate)
      .catch((error: unknown) => {
        if (error instanceof AppError && error.code === 'agent_instances_unavailable')
          throw unavailable()
        throw error
      })
    const provider = z.enum(LOCAL_AGENT_PROVIDERS).safeParse(id)
    const agent: RemovableAgent | undefined = z.string().uuid().safeParse(id).success
      ? { instanceId: id }
      : provider.success
        ? { provider: provider.data }
        : undefined

    if (!agent)
      throw new AppError(404, 'agent_not_found', 'This agent is not registered on that computer.')
    if (!presence.status?.customProviders) throw unavailable()

    return { target, agent }
  }

  const parsed = async (teamId: string, sent: z.infer<typeof sentSchema>) => {
    const { teamId: _teamId, ...value } = sent

    await deps.assertSealed(teamId, value)
    if (JSON.stringify(value).length > MAX_PROVIDER_CHARS)
      throw new AppError(400, 'custom_provider_invalid', 'That is too long. Enter fewer model IDs.')

    return value
  }

  routes.handle('agent.devices.agents.customProvider.get', async (c) => {
    const { target, agent } = await agentOn(c)

    return c.json({ provider: await deps.readCustomProvider(target, agent) })
  })

  routes.handle('agent.devices.agents.customProvider.put', zv('json', sentSchema), async (c) => {
    const body = c.req.valid('json')
    const { target, agent } = await agentOn(c, body.teamId)

    await deps.setCustomProvider(target, agent, await parsed(target.teamId, body))

    return c.json({ ok: true })
  })

  routes.handle('agent.devices.agents.customProvider.delete', async (c) => {
    const { target, agent } = await agentOn(c)

    await deps.setCustomProvider(target, agent, null)

    return c.body(null, 204)
  })

  routes.handle('agent.devices.agents.customProvider.check', zv('json', sentSchema), async (c) => {
    const body = c.req.valid('json')
    const { target, agent } = await agentOn(c, body.teamId)

    const value = await parsed(target.teamId, body)

    return c.json(await deps.checkCustomProvider(target, agent, value))
  })
}
