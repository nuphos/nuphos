// A real database, the real routes and poller, a fake Agent API behind `fetch`
// and a recording turn runner.

import { spyOn } from 'bun:test'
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

/** Everything sent so far; like the real feed, a poll returns what follows its offset. */
export const inbox: { from: string; id: string; text: string }[] = []

/** Run once, while a save is checking the key. */
export const keyCheck: { during?: () => Promise<unknown> } = {}

/** Stands in for the Agent API: the client takes the global `fetch` it is made with. */
export function startFakeAgentApi() {
  let polling = false

  // Like the real API, one long poll at a time; an aborted one frees the feed.
  async function holdFeed(signal?: AbortSignal | null): Promise<boolean> {
    if (polling) return false
    polling = true
    const release = () => {
      polling = false
    }

    signal?.addEventListener('abort', release, { once: true })
    await Bun.sleep(100)
    signal?.removeEventListener('abort', release)
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError')
    release()

    return true
  }

  const answer = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)

    if (init?.method && init.method !== 'GET') return Response.json({})
    // timeout=0 is the key check made while saving.
    if (url.searchParams.get('timeout') === '0') {
      await keyCheck.during?.()
      delete keyCheck.during

      return new Response(null, { status: 204 })
    }
    if (!(await holdFeed(init?.signal))) {
      return Response.json({ error: { code: 1_752_041 } }, { status: 409 })
    }
    const batch = inbox.slice(Number(url.searchParams.get('offset') ?? 0))

    if (batch.length === 0) return new Response(null, { status: 204 })
    const messages = batch.map((m) => ({ ...m, type: 'text', text: { body: m.text } }))

    return Response.json({
      entry: [{ changes: [{ value: { messages } }] }],
      next_offset: inbox.length,
    })
  }

  return spyOn(globalThis, 'fetch').mockImplementation(answer as typeof fetch)
}

export async function until(done: () => Promise<boolean> | boolean): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await done()) return
    await Bun.sleep(50)
  }
  throw new Error('the message was never read')
}
