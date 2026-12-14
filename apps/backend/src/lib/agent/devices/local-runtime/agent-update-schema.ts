import { z } from 'zod'

/** The agent CLIs a Box's host updates one at a time (`method: 'agentUpdate'`); grok updates itself. */
export const UPDATABLE_AGENTS = ['claude-code', 'codex', 'opencode', 'pi'] as const
export type UpdatableAgent = (typeof UPDATABLE_AGENTS)[number]

/** Present in the status of a host that updates one agent CLI by itself: the one updating, or
 *  why the last failed. Its absence tells an older host apart. Never fatal. */
export const agentUpdateSchema = z
  .object({
    updating: z.enum(UPDATABLE_AGENTS).optional(),
    error: z
      .object({ provider: z.enum(UPDATABLE_AGENTS), message: z.string().max(500) })
      .optional(),
  })
  .optional()
  .catch(undefined)
