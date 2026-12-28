// The WhatsApp developer manual says an account may get a new identifier (changing
// phone number is a common case). Not seen with a real account, from the manual only.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'

import { closeDb, connectDb } from '@/lib/db'

import {
  inbox,
  recordTurns,
  save,
  startFakeAgentApi,
  status,
  stored,
  turns,
  until,
} from './identifier-change-testing'
import { startWhatsAppPoller } from './poller'
import { whatsappAgents } from './store'

const OLD_ID = 'user:1000000000001'
const NEW_ID = 'user:1000000000009'
const KEY = 'key-of-a-not-real'

describe.skipIf(!process.env.TEST_MONGODB_URI)('the account identifier changes', () => {
  let server: ReturnType<typeof startFakeAgentApi>
  let stop: (() => void) | undefined

  const sendAndRead = async (from: string, id: string) => {
    inbox.push({ from, id, text: `message ${id}` })
    await until(async () => (await stored())?.lastMessageId === id)
    await Bun.sleep(200)
  }

  beforeAll(async () => {
    process.env.LINODE_BYOK_ENCRYPTION_KEY = '00'.repeat(32)
    await connectDb()
    server = startFakeAgentApi()
    recordTurns()
  })
  beforeEach(async () => {
    stop?.()
    await Bun.sleep(300)
    await whatsappAgents().deleteMany({})
    turns.length = 0
    expect((await save(KEY)).status).toBe(200)
    stop = startWhatsAppPoller()
    await sendAndRead(OLD_ID, 'm1')
    expect(turns).toHaveLength(1)
  })
  afterAll(async () => {
    stop?.()
    await Bun.sleep(300)
    await whatsappAgents().deleteMany({})
    await server.stop(true)
    await closeDb()
  })

  test('a message from a new identifier is not accepted and does not rebind', async () => {
    await sendAndRead(NEW_ID, 'm2')
    expect(turns).toHaveLength(1)
    expect((await stored())?.peer).toBe(OLD_ID)
  })

  test('the status says the connection needs attention', async () => {
    expect(await status()).not.toHaveProperty('needsReconnect', true)
    await sendAndRead(NEW_ID, 'm2')
    expect(await status()).toMatchObject({ needsReconnect: true })
  })

  test('Reconnect with the same key lets the member connect again', async () => {
    await sendAndRead(NEW_ID, 'm2')
    expect((await save(KEY)).status).toBe(200)
    // The old loop loses its lease on reconnect; restart instead of waiting for the next scan.
    stop?.()
    await Bun.sleep(300)
    stop = startWhatsAppPoller()
    await sendAndRead(NEW_ID, 'm3')
    expect(turns).toHaveLength(2)
    expect(await status()).not.toHaveProperty('needsReconnect', true)
  })

  test('after Reconnect no sender is remembered and the dropped message is not replayed', async () => {
    await sendAndRead(NEW_ID, 'm2')
    expect((await save(KEY)).status).toBe(200)
    expect(await stored()).not.toHaveProperty('peer')
    stop?.()
    await Bun.sleep(300)
    stop = startWhatsAppPoller()
    // Delivered again, as the feed does when nothing moved the stored offset.
    inbox.push({ from: NEW_ID, id: 'm2', text: 'message m2' })
    await Bun.sleep(1000)
    expect(turns).toHaveLength(1)
    expect(await stored()).not.toHaveProperty('peer')
  })

  test('the old sender writing again clears the mark', async () => {
    await sendAndRead(NEW_ID, 'm2')
    expect(await status()).toMatchObject({ needsReconnect: true })
    await sendAndRead(OLD_ID, 'm3')
    expect(await status()).not.toHaveProperty('needsReconnect', true)
    expect(turns).toHaveLength(2)
  })

  test('Reconnect with the same key keeps the sender of a connection that is not marked', async () => {
    expect((await save(KEY)).status).toBe(200)
    expect((await stored())?.peer).toBe(OLD_ID)
  })

  test('a different key still clears everything', async () => {
    await sendAndRead(NEW_ID, 'm2')
    expect((await save(`${KEY}-other`)).status).toBe(200)
    const agent = await stored()

    for (const field of ['peer', 'offset', 'lastMessageId', 'senderChanged']) {
      expect(agent).not.toHaveProperty(field)
    }
  })

  test('nothing from the new sender runs before a reconnect, even after a restart', async () => {
    await sendAndRead(NEW_ID, 'm2')
    stop?.()
    await Bun.sleep(300)
    stop = startWhatsAppPoller()
    await sendAndRead(NEW_ID, 'm3')
    expect(turns).toHaveLength(1)
    expect((await stored())?.peer).toBe(OLD_ID)
  })
})
