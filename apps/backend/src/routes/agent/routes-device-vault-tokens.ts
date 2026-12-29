import { z } from 'zod'

import {
  listLocalVaultTokens,
  useLocalVaultToken,
} from '@/lib/agent/devices/local-runtime/instances'
import { AppError } from '@/lib/errors'
import { zv } from '@/lib/validate'

import type { HostDevice } from './device-agent-host'
import type { AuthVariables } from '@/middleware/auth'
import type { Router } from '@/routes/registry/router'
import type { Context } from 'hono'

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
  routes: Router<'/agent', { Variables: AuthVariables }>,
  deps: VaultTokenDeps & {
    hostDevice: (c: Ctx, level: 'use') => Promise<HostDevice>
  },
) {
  // Only the computer can open what is shared with it, so it is asked each time; `agent`
  // adds the one that agent signs in with now. A computer that cannot add agents has none on
  // a Vault token, so nothing is shared with them.
  routes.handle('agent.devices.agents.vaultTokens.list', async (c) => {
    const agent = z.string().uuid().optional().safeParse(c.req.query('agent'))
    const host = await deps.hostDevice(c, 'use').catch((error: unknown) => {
      if (error instanceof AppError && error.code === 'agent_instances_unavailable') return null
      throw error
    })

    if (!host) return c.json({ vaults: [], tokens: [] })

    return c.json(await deps.vaultTokens(host.target, agent.success ? agent.data : undefined))
  })

  // Whoever uses the computer, as for removal. An added agent is named by its id; without one,
  // the computer's own Claude Code.
  for (const id of [
    'agent.devices.byDeviceId.agents.vaultToken.put',
    'agent.devices.byDeviceId.agents.byAgent.vaultToken.put',
  ] as const)
    routes.handle(id, zv('json', vaultTokenSchema), async (c) => {
      const instanceId = c.req.param('agent')
      const { target } = await deps.hostDevice(c, 'use')

      await deps.useVaultToken(target, instanceId, c.req.valid('json').token)

      return c.body(null, 204)
    })
}
