import { planSchema } from './core-schemas'
import {
  listPlansAgentInputSchema,
  listPlansQuerySchema,
  listPlansResponseSchema,
  planIdPathSchema,
} from './update-schemas'

import type { ApiOperations } from '../registry'

export const planApiOperations = {
  'plans.list': {
    tags: ['Plans'],
    summary: 'List plans',
    description: 'List recent plans visible to the current team or current user.',
    auth: 'bearer',
    querySchema: listPlansQuerySchema,
    responseSchema: listPlansResponseSchema,
    agent: {
      toolName: 'plan_list',
      readOnly: true,
      description:
        'List recent plans visible in the current Nuphos team context. Use this when the user asks for plan list, recent plans, or plan status without naming a plan id.',
      inputSchema: listPlansAgentInputSchema,
    },
  },
  'plans.get': {
    tags: ['Plans'],
    summary: 'Get a plan',
    description: 'Fetch one plan by public plan id, scoped to the current team or user.',
    auth: 'bearer',
    pathSchema: planIdPathSchema,
    responseSchema: planSchema,
    agent: {
      toolName: 'plan_get',
      readOnly: true,
      description: 'Fetch a plan by id and return its latest lifecycle and per-command status.',
      inputSchema: planIdPathSchema,
    },
  },
} as const satisfies ApiOperations
