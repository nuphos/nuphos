// A Claude Code signed out misses a channel post; signing it in again through its own CLI gets the
// post answered at once, with no reconnect. All fictional.
// Run with: bun scripts/e2e/run-sign-in-wake.ts
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { inDatabase } from './agent-sign-in-scenarios.ts'
import { backendLines, backendLog } from './backend-log.ts'
import { client, must } from './binding-access-scenarios.ts'
import { artifacts, stopAll, until } from './processes.ts'
import { startSecondComputer } from './second-computer.ts'
import { startStack } from './stack.ts'
import { fixtureBundle } from './tunnel-scenarios.ts'

const count = (from: number, event: string) =>
  backendLog(from).filter((line) => line.includes(`"event":"${event}"`)).length

let failed = false

try {
  console.log(`Artifacts: ${artifacts}`)
  const stack = await startStack()
  const owner = client(stack.apiUrl, stack.token)
  const me = (await owner('GET', '/auth/me')).body as { user?: { id: string }; id?: string }
  const ownerId = me.user?.id ?? me.id ?? ''
  const computerOf = async (label: string, runtimeDir?: string) => {
    let agentHome = ''
    const computer = await startSecondComputer(stack, label, {
      runtimeDir,
      prepare: (home, agentDir) => {
        const bin = join(home, '.local', 'bin')

        agentHome = agentDir
        mkdirSync(bin, { recursive: true })
        copyFileSync(join(import.meta.dirname, 'fixture-claude.mjs'), join(bin, 'claude'))
        chmodSync(join(bin, 'claude'), 0o755)
      },
    })

    return { deviceId: computer.deviceId, agentHome }
  }
  const fixture = await computerOf('E2E CLI Claude Code', fixtureBundle(stack, 'sign-in-wake'))
  const agent = async (deviceId: string) => {
    const added = await owner('POST', `/agent/devices/${deviceId}/agents`, {
      teamId: stack.teamId,
      provider: 'claude-code',
    })

    must(added.status === 201, `a Claude Code, got ${String(added.status)} ${added.text}`)

    return added.body as { runtimeId: string; instanceId: string }
  }
  const post = (channelId: string, text: string) =>
    owner('POST', `/agent/conversations/${channelId}/channel-messages`, {
      teamId: stack.teamId,
      text,
    })
  // A channel with one Bot on the agent, which answered here before: it has a place.
  const channelOn = async (runtimeId: string, title: string) => {
    const { sessionId } = (await owner('POST', '/agent/channels', { teamId: stack.teamId, title }))
      .body as { sessionId: string }
    const bot = await owner('POST', '/agent/bots', {
      teamId: stack.teamId,
      title: `${title} Bot`,
      agentRuntime: 'claude-code',
      runtimeId,
    })

    must(bot.status === 201, `a Bot, got ${String(bot.status)} ${bot.text}`)
    const joined = await owner('POST', `/agent/conversations/${sessionId}/agents`, {
      teamId: stack.teamId,
      sessionId: (bot.body as { sessionId: string }).sessionId,
    })

    must(joined.status < 300, `the Bot to join, got ${String(joined.status)} ${joined.text}`)
    inDatabase(
      stack.mongoUri,
      `const id = process.argv[2]
      const row = await db.collection('agent_conversations').findOne({ sessionId: id })
      const set = Object.fromEntries(row.agentSessionIds.map((s) => ['agentReadIndex.' + s, -1]))
      await db.collection('agent_conversations').updateOne({ sessionId: id }, { $set: set })`,
      sessionId,
    )

    return sessionId
  }
  // Posts while the agent is signed out; the Bot fails once, which is how the backend learns.
  const missAPost = async (runtimeId: string, title: string) => {
    const channel = await channelOn(runtimeId, title)
    const mark = backendLines()

    await post(channel, 'Status?')
    await until(
      `the signed-out Bot of ${title} to fail`,
      async () => count(mark, 'agent.channel.turn_failed') > 0,
    )

    return channel
  }
  const answered = (from: number) =>
    until(
      'the missed post to be answered at once',
      async () => count(from, 'agent.chat.first_output') > 0,
      30_000,
    )

  // Its host takes an added agent up on its next status report.
  const second = await agent(fixture.deviceId)

  await new Promise((settle) => setTimeout(settle, 15_000))

  // Through the agent's own CLI: its credential appears, then the app is told.
  await missAPost(second.runtimeId, 'Cli')
  const config = join(
    fixture.agentHome,
    'instances',
    second.instanceId,
    'users',
    ownerId,
    'claude-home',
  )

  mkdirSync(config, { recursive: true })
  writeFileSync(
    join(config, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'e2e', subscriptionType: 'max' } }),
  )
  // The backend reads the credential from its host's next status report, then the CLI tells it.
  await new Promise((settle) => setTimeout(settle, 15_000))
  const mark = backendLines()
  const told = await owner(
    'DELETE',
    `/teams/${stack.teamId}/agent-runtimes/${second.runtimeId}/sign-in-requests`,
  )

  must(told.status === 204, `the settle to be taken, got ${String(told.status)} ${told.text}`)
  await answered(mark)
  console.log('PASS signing in through its own CLI answers the missed post at once')
} catch (error) {
  failed = true
  console.error(error)
} finally {
  await stopAll()
}
process.exit(failed ? 1 : 0)
