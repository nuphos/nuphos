import { randomUUID } from 'node:crypto'

import { Hono } from 'hono'

import { sealers } from '@/lib/byos/secrets'
import { AppError } from '@/lib/errors'
import { withBridgesAllowed } from '@/lib/team-encryption'
import { createWhatsAppClient, WhatsAppError } from '@/lib/whatsapp/api'
import { whatsappAgents } from '@/lib/whatsapp/store'
import { requireAuth } from '@/middleware/auth'
import { resolveVerifiedTeamId } from '@/routes/agent'
import { createRouter } from '@/routes/registry/router'

import type { AuthVariables } from '@/middleware/auth'

// Each member connects their own WhatsApp agent: the API key is bound to the
// WhatsApp account that created it, and only that account can message the agent.
const router = createRouter('/whatsapp', new Hono<{ Variables: AuthVariables }>())

router.use(requireAuth)

async function teamIdOf(c: Parameters<typeof resolveVerifiedTeamId>[0], candidate?: string) {
  const teamId = await resolveVerifiedTeamId(c, candidate)

  if (!teamId) throw new AppError(400, 'invalid_request', 'Valid teamId is required')

  return teamId
}

// Never returns the key, only whether it still works.
router.handle('whatsapp.list', async (c) => {
  const teamId = await teamIdOf(c, c.req.query('teamId'))
  const agent = await whatsappAgents().findOne({ teamId, userId: c.get('userId') })

  return c.json({
    connected: Boolean(agent),
    invalid: Boolean(agent?.invalid),
    ...(agent?.senderChanged ? { needsReconnect: true } : {}),
  })
})

router.handle('whatsapp.put', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const teamId = await teamIdOf(c, typeof body.teamId === 'string' ? body.teamId : undefined)
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''

  if (!apiKey) throw new AppError(400, 'invalid_request', 'apiKey is required')
  const existing = await whatsappAgents().findOne({ teamId, userId: c.get('userId') })
  // The same key keeps its place in the feed; a new key is a new agent and
  // starts clean, so the first sender it sees becomes the one we answer.
  const sameKey = existing && sealers.whatsapp.open(existing.token) === apiKey

  // A poll that answers, or that finds the agent already polled, proves the key
  // works. It resumes at the stored offset so the check never drops messages.
  try {
    await createWhatsAppClient({ token: apiKey }).poll({
      offset: sameKey ? existing.offset : undefined,
      timeoutSec: 0,
    })
  } catch (err) {
    if (!(err instanceof WhatsAppError) || err.failure === 'unavailable') {
      throw new AppError(502, 'whatsapp_unavailable', 'WhatsApp did not answer; try again')
    }
    if (err.failure === 'invalid_token') {
      throw new AppError(400, 'invalid_whatsapp_key', 'WhatsApp rejected this API key')
    }
  }
  await withBridgesAllowed(teamId, async () => {
    // The member reconnected after their identifier changed, so the next sender is
    // accepted. That relies on the Agent API letting only the key's creator message
    // the agent; nothing here enforces it. The mark is matched by the write itself:
    // the poller may have set it during the key check above.
    if (sameKey) {
      await whatsappAgents().updateOne(
        { teamId, userId: c.get('userId'), senderChanged: true },
        { $unset: { peer: '', senderChanged: '' } },
      )
    }
    await whatsappAgents().updateOne(
      { teamId, userId: c.get('userId') },
      {
        $set: {
          token: sealers.whatsapp.seal(apiKey),
          // Hands the agent to whichever instance polls next: a loop still
          // holding the old key stops at its next lease renewal.
          leaseOwner: 'reconnect',
        },
        $unset: {
          invalid: '',
          leaseUntil: '',
          ...(sameKey ? {} : { offset: '', lastMessageId: '', peer: '', senderChanged: '' }),
        },
        $setOnInsert: { sessionId: randomUUID(), createdAt: new Date() },
      },
      { upsert: true },
    )
  })

  return c.json({ connected: true })
})

router.handle('whatsapp.delete', async (c) => {
  const teamId = await teamIdOf(c, c.req.query('teamId'))

  await whatsappAgents().deleteOne({ teamId, userId: c.get('userId') })

  return c.json({ connected: false })
})

export const whatsappRoutes = router.mount()
