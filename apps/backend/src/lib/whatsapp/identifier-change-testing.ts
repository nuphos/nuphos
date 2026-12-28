// A real database, the real routes and poller, a fake Agent API over HTTP
// (WHATSAPP_API_BASE_URL) and a recording turn runner.

import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { installTurnRunner } from '@/lib/agent/turn-runner'
import { errorHandler } from '@/lib/errors'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAuthMiddleware } from '@/lib/test/doubles/auth-middleware'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useMessageAttribution } from '@/lib/test/doubles/message-attribution'
import { whatsappRoutes } from '@/routes/whatsapp'

import { whatsappAgents } from './store'

import type { AuthVariables } from '@/middleware/auth'

export const TEAM = new ObjectId().toHexString()
export const MEMBER_A = 'member-a'

useAuthMiddleware({
  requireAuth: async (c, next) => {
    c.set('userId', MEMBER_A)
    await next()
  },
})
useIdentity({
  getTeamMembership: async (userId, teamId) =>
    teamId === TEAM && userId === MEMBER_A ? ({ role: 'MEMBER' } as never) : null,
})
useMessageAttribution({ createMessageMetadata: async () => ({ version: 1 }) as never })
useAgentDb({ getConversationWithMessages: async () => null })

export const turns: { userId: string; text: string }[] = []

export function recordTurns(): void {
  installTurnRunner({
    admitChannelTurn: async () => ({ mode: 'run', carried: [], release: () => {} }),
    runAgentForTrigger: async ({ userId, firstMessage }) => {
      turns.push({ userId, text: firstMessage })

      return { status: 'completed' }
    },
  })
}

const app = new Hono<{ Variables: AuthVariables }>()

app.route('/whatsapp', whatsappRoutes)
app.onError(errorHandler)

export const save = (apiKey: string) =>
  app.request('/whatsapp', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ teamId: TEAM, apiKey }),
  })
export const status = async () =>
  (await app.request(`/whatsapp?teamId=${TEAM}`)).json() as Promise<Record<string, unknown>>
export const stored = () => whatsappAgents().findOne({ teamId: TEAM, userId: MEMBER_A })

/** Messages waiting to be delivered to the next long poll. */
export const inbox: { from: string; id: string; text: string }[] = []

export function startFakeAgentApi() {
  const port = Number(new URL(process.env.WHATSAPP_API_BASE_URL!).port)

  return Bun.serve({
    port,
    async fetch(req) {
      const url = new URL(req.url)

      if (req.method !== 'GET') return Response.json({})
      // timeout=0 is the key check made while saving.
      if (url.searchParams.get('timeout') === '0') return new Response(null, { status: 204 })
      const batch = inbox.splice(0)

      if (batch.length === 0) {
        await Bun.sleep(100)

        return new Response(null, { status: 204 })
      }
      const messages = batch.map((m) => ({ ...m, type: 'text', text: { body: m.text } }))

      return Response.json({ entry: [{ changes: [{ value: { messages } }] }] })
    },
  })
}

export async function until(done: () => Promise<boolean> | boolean): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await done()) return
    await Bun.sleep(50)
  }
  throw new Error('the message was never read')
}
