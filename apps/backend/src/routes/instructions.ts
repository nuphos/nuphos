import { Hono } from 'hono'

import { getConversationBySessionId } from '@/lib/agent/db'
import { conversationTurnInFlight } from '@/lib/agent/run-admission'
import { getActiveAgentRunForSession } from '@/lib/agent/run-store'
import { AppError } from '@/lib/errors'
import {
  createInstructionSchema,
  instructionScopeSchema,
  scopeSwitchSchema,
  updateInstructionSchema,
} from '@/lib/instructions/schema'
import {
  createInstruction,
  deleteInstruction,
  listInstructions,
  setScopeEnabled,
  updateInstruction,
} from '@/lib/instructions/service'
import { zv } from '@/lib/validate'
import { createRouter } from '@/routes/registry/router'

import type { InstructionActor } from '@/lib/instructions/schema'
import type { TeamAuthVariables } from '@/middleware/auth'
import type { ConversationTeamAuthVariables } from '@/routes/teams/conversation-auth'
import type { Context, MiddlewareHandler } from 'hono'

type InstructionsVariables = TeamAuthVariables &
  Pick<ConversationTeamAuthVariables, 'conversationAgent'>

const router = createRouter(
  '/teams/:teamId/instructions',
  new Hono<{ Variables: InstructionsVariables }>(),
)

function actorOf(c: Context<{ Variables: InstructionsVariables }>): InstructionActor {
  return { teamId: c.get('teamId'), userId: c.get('userId'), role: c.get('teamRole') }
}

/** A turn of the conversation runs, here or on another replica, whoever or whatever started it. */
async function turnRunning(sessionId: string): Promise<boolean> {
  if (conversationTurnInFlight(sessionId)) return true
  const conversation = await getConversationBySessionId(sessionId)

  return Boolean(
    conversation && (await getActiveAgentRunForSession(conversation.userId, sessionId)),
  )
}

// Runtime writes are allowed only while a turn is live; with no turn this
// fails closed.
const refuseIdleConversationWrites: MiddlewareHandler<{
  Variables: InstructionsVariables
}> = async (c, next) => {
  const agent = c.get('conversationAgent')

  if (agent) {
    if (!(await turnRunning(agent.sessionId))) {
      throw new AppError(
        403,
        'instructions_active_turn_required',
        'Instructions can only be changed while a turn is running',
      )
    }
  }
  await next()
}

router.handle('teams.instructions.list', async (c) => c.json(await listInstructions(actorOf(c))))

router.handle(
  'teams.instructions.create',
  refuseIdleConversationWrites,
  zv('json', createInstructionSchema),
  async (c) => c.json(await createInstruction(actorOf(c), c.req.valid('json')), 201),
)

router.handle(
  'teams.instructions.update',
  refuseIdleConversationWrites,
  zv('json', updateInstructionSchema),
  async (c) =>
    c.json(await updateInstruction(actorOf(c), c.req.param('instructionId'), c.req.valid('json'))),
)

router.handle('teams.instructions.delete', refuseIdleConversationWrites, async (c) => {
  await deleteInstruction(actorOf(c), c.req.param('instructionId'))

  return c.body(null, 204)
})

// Turning a scope off is a person's choice, never an agent's.
router.handle('teams.instructions.scopes.put', zv('json', scopeSwitchSchema), async (c) => {
  if (c.get('conversationAgent')) {
    throw new AppError(403, 'forbidden', 'Agents cannot turn instructions on or off')
  }
  const scope = instructionScopeSchema.parse(c.req.param('scope'))

  await setScopeEnabled(actorOf(c), scope, c.req.valid('json').enabled)

  return c.json(await listInstructions(actorOf(c)))
})

export const instructionsRoutes = router.mount()
