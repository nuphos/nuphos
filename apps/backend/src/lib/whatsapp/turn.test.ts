import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'

import { installTurnRunner, resetTurnRunner } from '@/lib/agent/turn-runner'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useMessageAttribution } from '@/lib/test/doubles/message-attribution'

import { handleWhatsAppMessage } from './turn'

import type { WhatsAppAgent } from './store'

const deleted: unknown[] = []
let member = true

useDb({
  db: (() => ({
    collection: () => ({
      deleteOne: async (filter: unknown) => {
        deleted.push(filter)
      },
    }),
  })) as never,
})
useIdentity({
  getTeamMembership: async () => (member ? ({ role: 'MEMBER' } as never) : null),
  signNuphosToken: () => 'token',
})
useMessageAttribution({
  createMessageMetadata: async () =>
    ({
      version: 1,
      sender: { type: 'user', id: 'u1', displayName: 'Ada' },
      source: 'whatsapp',
    }) as never,
})
useAgentDb({ getConversationWithMessages: async () => null })

const agent = {
  _id: 'agent-1',
  teamId: 'team-1',
  userId: 'u1',
  sessionId: 'session-1',
} as unknown as WhatsAppAgent
const message = { id: 'm1', from: '15550001', text: 'hello' }

function setup(admit: unknown) {
  const sent: string[] = []
  const ran: unknown[] = []
  const released = { count: 0 }
  let finish: () => void = () => {}
  const turnDone = new Promise<void>((resolve) => {
    finish = resolve
  })

  installTurnRunner({
    admitChannelTurn: (async () => {
      if (admit instanceof Error) throw admit

      return admit === 'run'
        ? {
            mode: 'run',
            carried: [],
            release: () => {
              released.count++
            },
          }
        : { mode: admit }
    }) as never,
    runAgentForTrigger: (async (params: unknown) => {
      ran.push(params)
      await turnDone

      return {}
    }) as never,
  })

  return {
    sent,
    ran,
    released,
    finish,
    client: {
      sendText: async (_to: string, text: string) => {
        sent.push(text)
      },
    },
  }
}

describe('handleWhatsAppMessage', () => {
  beforeEach(() => {
    deleted.length = 0
    member = true
  })
  afterEach(resetTurnRunner)

  test('resolves once the message is admitted, while the turn is still running', async () => {
    const t = setup('run')

    await handleWhatsAppMessage({
      agent,
      client: t.client,
      message,
      signal: new AbortController().signal,
    })
    expect(t.released.count).toBe(0)
    t.finish()
    await new Promise((r) => setTimeout(r, 20))
    expect(t.ran).toHaveLength(1)
    expect(t.released.count).toBe(1)
  })

  test('a message taken by the running turn starts nothing and says nothing', async () => {
    const t = setup('taken')

    await handleWhatsAppMessage({
      agent,
      client: t.client,
      message,
      signal: new AbortController().signal,
    })
    expect(t.ran).toHaveLength(0)
    expect(t.sent).toHaveLength(0)
  })

  test('a message that could not be held asks the member to send it again', async () => {
    const t = setup('busy')

    await handleWhatsAppMessage({
      agent,
      client: t.client,
      message,
      signal: new AbortController().signal,
    })
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0]).toContain('send it again')
  })

  test('a member who left the team ends the agent and starts nothing', async () => {
    const t = setup('run')

    member = false
    await handleWhatsAppMessage({
      agent,
      client: t.client,
      message,
      signal: new AbortController().signal,
    })
    expect(deleted).toHaveLength(1)
    expect(t.ran).toHaveLength(0)
  })

  test('a failing admission replies with the error text, and a disconnected agent stays silent', async () => {
    const quiet = spyOn(console, 'error').mockImplementation(() => {})
    const live = setup(new Error('boom'))

    await handleWhatsAppMessage({
      agent,
      client: live.client,
      message,
      signal: new AbortController().signal,
    })
    expect(live.sent).toEqual(['Nuphos hit an error while handling this request.'])

    const gone = setup(new Error('boom'))
    const abort = new AbortController()

    abort.abort()
    await handleWhatsAppMessage({ agent, client: gone.client, message, signal: abort.signal })
    expect(gone.sent).toHaveLength(0)
    quiet.mockRestore()
  })
})
