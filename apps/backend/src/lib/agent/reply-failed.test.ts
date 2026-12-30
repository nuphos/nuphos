import { describe, expect, spyOn, test } from 'bun:test'

import * as localRuntimes from '@/lib/claude-code-preview/local-runtime-catalog'
import { OpenAbRpcError } from '@/lib/claude-code-preview/openab-acp-errors'
import * as runtimeQuota from '@/lib/claude-code-preview/runtime-quota'
import { AppError } from '@/lib/errors'
import { useDb } from '@/lib/test/doubles/db'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { usageHolds } from './bot-presence'
import { agentConversations } from './db'
import { clearSpent } from './db/participants'
import { noteReplyFailed, usageResetsAtOf } from './reply-failed'

import type * as dbActual from '@/lib/db'

const memory = portabilityDb()

useDb({ db: (() => memory) as unknown as typeof dbActual.db })

const signedOut = () => new AppError(409, 'runtime_login_required', 'Sign the agent in again.')
const offline = () => new AppError(409, 'runtime_offline', 'The computer is offline.')
// As claude-agent-acp 0.74.0 relayed it (#7792).
const planLapsed = () =>
  new OpenAbRpcError(
    '**Internal Error** (code: -32603)\nInternal error: Claude Code can\'t use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly)\n> {"errorKind":"oauth_org_not_allowed"}',
    -32603,
  )

/** A channel with a member's post, and a Bot owned by someone who is not in it. */
async function seed(bot: string) {
  await agentConversations().insertOne({
    sessionId: `${bot}-channel`,
    userId: 'member',
    teamId: 'team',
    title: 'Chat',
    messageCount: 1,
  } as never)
  await agentConversations().insertOne({
    sessionId: bot,
    userId: 'owner',
    teamId: 'team',
    title: 'Scribe',
    agentRuntime: 'claude-code',
  } as never)
}

describe('a channel reply that failed (#4179)', () => {
  test('because the Bot is signed out tells its owner, once however often it fails', async () => {
    const told: { userIds: string[]; push: unknown }[] = []

    await seed('bot-a')
    for (let post = 0; post < 3; post++)
      await noteReplyFailed('bot-a-channel', 'bot-a', signedOut(), (userIds, push) => {
        told.push({ userIds, push })
      })

    expect(told).toEqual([
      {
        userIds: ['owner'],
        push: expect.objectContaining({
          sessionId: 'bot-a',
          teamId: 'team',
          title: 'Bot signed out',
          body: expect.stringContaining('Scribe could not reply in a channel'),
        }),
      },
    ])
  })

  test('because its Claude plan has lapsed tells its owner to renew, not to sign in (#7807)', async () => {
    const told: { title: string; body: string }[] = []

    await seed('bot-c')
    await noteReplyFailed('bot-c-channel', 'bot-c', planLapsed(), (_userIds, push) => {
      told.push({ title: push.title, body: push.body })
    })

    expect(told).toEqual([
      {
        title: 'Bot’s Claude plan ended',
        body: 'Scribe could not reply in a channel. This agent’s Claude plan has ended or has a payment past due. Renew it at https://claude.ai/settings/billing, sign it in with another account, or switch to another runtime.',
      },
    ])
  })

  test('for any other reason does not tell its owner', async () => {
    const told: string[][] = []

    await seed('bot-b')
    await noteReplyFailed('bot-b-channel', 'bot-b', offline(), (userIds) => {
      told.push(userIds)
    })

    expect(told).toEqual([])
  })
})

test("a spent agent is waited for until the conversation's model family resets (#8120)", async () => {
  const soon = new Date(Date.now() + 30 * 60_000).toISOString()
  const later = new Date(Date.now() + 72 * 3_600_000).toISOString()
  const spent = (id: string, resetsAt: string) => ({ id, label: id, usedPercent: 100, resetsAt })
  const listed = spyOn(localRuntimes, 'listOwnLocalRuntimes').mockResolvedValue([
    { id: 'agy', provider: 'antigravity', label: 'Agy', status: 'active' } as never,
  ])
  const read = spyOn(runtimeQuota, 'fetchRuntimeQuota').mockResolvedValue({
    runtimeId: 'agy',
    provider: 'antigravity',
    fetchedAt: '',
    available: true,
    windows: [spent('gemini-5h', soon), spent('3p-weekly', later)],
  })
  const on = (model: string) =>
    usageResetsAtOf({
      teamId: 'team',
      userId: 'owner',
      runtimeId: 'agy',
      initialSessionConfig: { model },
    })

  try {
    expect(await on('gemini-3-pro')).toBe(soon)
    expect(await on('claude-opus-4-6')).toBe(later)
  } finally {
    listed.mockRestore()
    read.mockRestore()
  }
})

describe('a Bot refused for an allowance no reset gives back (#8995)', () => {
  const refused = (notice: string) =>
    new OpenAbRpcError(
      `**Internal Error** (code: -32603)\nInternal error: The model provider refused the request: ${notice}`,
      -32603,
    )
  const held = (bot: string) => usageHolds([{ userId: 'owner', sessionId: bot }])

  async function failedIn(bot: string, error: Error) {
    await seed(bot)
    await agentConversations().updateOne(
      { sessionId: `${bot}-channel` },
      { $set: { kind: 'channel', agentSessionIds: [bot] } },
    )
    await noteReplyFailed(`${bot}-channel`, bot, error)
  }

  test('reads as out of usage until it replies again', async () => {
    await failedIn('bot-spent', refused('Key limit exceeded (total limit): $1.00 of $1.00'))
    expect(await held('bot-spent')).toEqual([{}])

    await clearSpent('bot-spent')
    expect(await held('bot-spent')).toEqual([undefined])
  })

  test('is left to its queue hold when the limit resets', async () => {
    await failedIn('bot-daily', refused('Key limit exceeded (daily limit): $1.00 of $1.00'))
    expect(await held('bot-daily')).toEqual([undefined])
  })
})
