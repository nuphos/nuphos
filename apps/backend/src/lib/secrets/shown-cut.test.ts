import { afterEach, describe, expect, spyOn, test } from 'bun:test'

import { config } from '@/config'
import { mongo } from '@/lib/db'
import * as store from '@/lib/discord/store'
import { buildAgentCard } from '@/lib/lark/card'
import { postDiscordToolApproval } from '@/routes/discord/approval'
import { handleDiscordMention } from '@/routes/discord/mention'

import type { DiscordMessageDependencies } from '@/routes/discord/mention'

const KEY = `ghp_${'A1b2C3d4E'.repeat(4)}`

/** `KEY` placed so that a cut at `limit` characters falls in the middle of it. */
const across = (limit: number) => `${'a '.repeat((limit - 20) / 2)}${KEY} end`

describe('text cut for a chat card', () => {
  test.each([
    ['body', { body: across(8000), steps: [] }],
    ['step title', { body: 'x', steps: [{ id: '1', title: across(80), status: 'complete' }] }],
    [
      'step detail',
      { body: 'x', steps: [{ id: '1', title: 't', status: 'complete', detail: across(120) }] },
    ],
  ] as const)('%s is cut from the shown text', (_name, state) => {
    const card = JSON.stringify(
      buildAgentCard({ ...state, steps: [...state.steps], phase: 'running' }),
    )

    expect(card).not.toContain(KEY.slice(0, 10))
  })
})

describe('text cut for a Discord thread or approval', () => {
  const botToken = config.discord.botToken
  const spies: { mockRestore: () => void }[] = []

  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore()
    config.discord.botToken = botToken
  })

  test('the thread name is cut from the shown text', async () => {
    let name = ''
    const found = (value: object | null) => () => ({ findOne: () => Promise.resolve(value) })
    const done = () => Promise.resolve()
    const dependencies = {
      claimDiscordEvent: () => Promise.resolve(true),
      refreshDiscordEventClaim: done,
      markDiscordEvent: done,
      discordAgentThreads: found(null),
      discordInstallations: found({ teamId: 't', generation: 1 }),
      discordChannelMappings: found({}),
      discordUserMappings: found({ nuphosUserId: 'u' }),
      getTeamMembership: () => Promise.resolve({}),
      getDiscordChannel: () => Promise.resolve({ type: 0 }),
      createDiscordThread: (args: { name: string }) => {
        name = args.name

        // Nothing after the name matters here.
        return Promise.reject(new Error('stop'))
      },
    } as unknown as DiscordMessageDependencies

    await handleDiscordMention(
      {
        id: '1',
        guild_id: 'g',
        channel_id: 'c',
        content: `<@bot> ${across(80)}`,
        author: { id: 'a' },
        mentions: [{ id: 'bot' }],
      },
      'bot',
      false,
      dependencies,
    )

    expect(name).not.toBe('')
    expect(name).not.toContain(KEY.slice(0, 10))
  })

  test('the approval label is cut from the shown text', async () => {
    const collection = () =>
      ({
        updateOne: () => Promise.resolve({ matchedCount: 1 }),
        insertOne: () => Promise.resolve({}),
      }) as never
    let posted = ''

    config.discord.botToken = 'not-real'
    spies.push(
      spyOn(store, 'discordInstallations').mockImplementation(collection),
      spyOn(store, 'discordChannelMappings').mockImplementation(collection),
      spyOn(store, 'discordDecisions').mockImplementation(collection),
      spyOn(mongo, 'startSession').mockReturnValue({
        withTransaction: (run: () => Promise<void>) => run(),
        endSession: () => Promise.resolve(),
      } as never),
      spyOn(globalThis, 'fetch').mockImplementation((async (_url: unknown, init?: RequestInit) => {
        posted += typeof init?.body === 'string' ? init.body : ''

        return Response.json({ id: '1' })
      }) as typeof fetch),
    )

    await postDiscordToolApproval({
      request: { toolCallId: 'call', toolLabel: across(180) },
      guildId: 'g',
      channelId: 'c',
      parentChannelId: 'p',
      installationGeneration: 1,
      teamId: 't',
      sessionId: 's',
      actorUserId: 'u',
    })

    expect(posted).toContain('Approval required')
    expect(posted).not.toContain(KEY.slice(0, 10))
  })
})
