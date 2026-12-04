import { z } from 'zod'

import {
  listLocalVaultTokens,
  useLocalVaultToken,
} from '@/lib/agent/devices/local-runtime/instances'
import { AppError } from '@/lib/errors'
import { zv } from '@/lib/validate'

import type { HostDevice } from './device-agent-host'
import type { RemovableAgent } from '@/lib/agent/devices/local-runtime/protocol'
import type { AuthVariables } from '@/middleware/auth'
import type { Context, Hono } from 'hono'

type Ctx = Context<{ Variables: AuthVariables }>

// A Vault item by its owner and name, as the computer listed it; null signs in without one.
const vaultTokenSchema = z.object({
  token: z
    .object({
      owner: z.string().regex(/^\w[\w-]{0,63}$/),
      item: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
    })
    .nullable(),
})

export const vaultTokenDeps = {
  vaultTokens: listLocalVaultTokens,
  useVaultToken: useLocalVaultToken,
}

export type VaultTokenDeps = typeof vaultTokenDeps

/** Signing an added Claude Code agent in with a Claude Code token shared to its computer. */
export function vaultTokenRoutes(
  routes: Hono<{ Variables: AuthVariables }>,
  deps: VaultTokenDeps & {
    hostDevice: (c: Ctx, level: 'manage') => Promise<HostDevice>
    removableBy: (c: Ctx, agent: RemovableAgent) => Promise<HostDevice>
  },
) {
  // Only the computer can open what is shared with it, so it is asked each time; `agent`
  // adds the one that agent signs in with now. A computer that cannot add agents has none on
  // a Vault token, so nothing is shared with them.
  routes.get('/devices/:deviceId/agents/vault-tokens', async (c) => {
    const agent = z.string().uuid().optional().safeParse(c.req.query('agent'))
    const host = await deps.hostDevice(c, 'manage').catch((error: unknown) => {
      if (error instanceof AppError && error.code === 'agent_instances_unavailable') return null
      throw error
    })

    if (!host) return c.json({ vaults: [], tokens: [] })

    return c.json(await deps.vaultTokens(host.target, agent.success ? agent.data : undefined))
  })

  // Managers, or whoever is still adding this agent, as for removal. An added agent is named by
  // its id; without one, the computer's own Claude Code.
  for (const path of [
    '/devices/:deviceId/agents/vault-token',
    '/devices/:deviceId/agents/:agent{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}}/vault-token',
  ])
    routes.put(path, zv('json', vaultTokenSchema), async (c) => {
      const instanceId = c.req.param('agent')
      const { target } = await deps.removableBy(
        c,
        instanceId ? { instanceId } : { provider: 'claude-code' as const },
      )

      await deps.useVaultToken(target, instanceId, c.req.valid('json').token)

      return c.body(null, 204)
    })
}
