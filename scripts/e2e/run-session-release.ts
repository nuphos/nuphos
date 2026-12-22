// #5002 and #7645, `bun scripts/e2e/run-session-release.ts`: an archived conversation's runtime session
// is closed; an idle one keeps it, and past the runtime's TTL only leaves the replica and resumes it.
// Real backend, MongoDB and OpenAB with the scripted agent, so the close goes through the gateway.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { Glob } from 'bun'

import { backendLines, backendLog } from './backend-log.ts'
import { client, must } from './binding-access-scenarios.ts'
import { artifacts, stopAll, until } from './processes.ts'
import { startStack } from './stack.ts'

// The replica's holder pass, which is what releases the sessions.
const SWEEP_MS = 20_000
// Past OpenAB's default `session_ttl_hours` of 4.
const PAST_RUNTIME_TTL_MS = 5 * 60 * 60 * 1000
let failed = false

const check = (label: string, ok: boolean) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`)
  if (!ok) failed = true
}

try {
  console.log(`Artifacts: ${artifacts}`)
  // No Redis: `holdSession` installs the sweep either way, so one replica runs it alone.
  const stack = await startStack()
  const as = client(stack.apiUrl, stack.token)
  const teamId = stack.teamId
  const detail = async (id: string) => {
    const read = await as('GET', `/agent/conversations/${id}?teamId=${teamId}`)

    must(read.status === 200, `detail of ${id}, got ${read.text}`)

    return read.text
  }
  const say = async (id: string, marker: string) => {
    const sent = await as('POST', '/agent/chat', {
      id,
      teamId,
      messages: [
        {
          id: randomUUID(),
          role: 'user',
          parts: [{ type: 'text', text: `E2E_DELIVERY:${marker}` }],
        },
      ],
    })

    must(sent.status === 200, `chat to start, got ${sent.text}`)
    await until(
      `${marker} to be answered`,
      async () => (await detail(id)).includes(`ACK E2E_DELIVERY:${marker}`),
      90_000,
    )
  }
  // One JSON line per session the fixture agents opened for a conversation: the computers' own
  // model discovery opens sessions too, without the conversation's MCP servers.
  const opened = () =>
    readFileSync(stack.acpLog, 'utf8')
      .split('\n')
      .filter((line) => line.includes('"event":"session"') && !line.includes('"mcpServers":[]'))
      .length
  const released = (from: number, id: string) =>
    backendLog(from).filter(
      (line) => line.includes('"agent.openab_session.released"') && line.includes(id),
    )
  // Each joined computer runs its own OpenAB, logging under its home in the artifacts.
  const resets = () =>
    [...new Glob('computer-*/.nuphos-agent/users/*/*/openab.log').scanSync(artifacts)]
      .flatMap((log) => readFileSync(join(artifacts, log), 'utf8').split('\n'))
      .filter((line) => line.includes('session reset'))

  // Two conversations, each answered, so this replica holds a runtime session for each.
  const archived = randomUUID()
  const kept = randomUUID()

  await say(archived, 'to-archive')
  await say(kept, 'to-keep')
  check('both conversations opened a runtime session', opened() === 2)

  const from = backendLines()
  const resetsBefore = resets().length
  const archivedAt = Date.now()
  const moved = await as('PATCH', `/agent/conversations/${archived}/archive`, {
    teamId,
    archived: true,
  })

  must(moved.status === 200, `archive of ${archived}, got ${moved.text}`)

  // 1. The archived conversation's session goes back within the sweep window.
  await until(
    'the sweep to release the archived session',
    async () => released(from, archived).length > 0,
    SWEEP_MS * 3,
  )
  const releasedIn = Date.now() - archivedAt

  console.log(
    `\nReleased ${String(releasedIn)}ms after the archive (sweep every ${String(SWEEP_MS)}ms)`,
  )
  for (const line of released(from, archived)) console.log(`  ${line}`)
  check(`released within one sweep window`, releasedIn < SWEEP_MS * 2)

  // 2. The runtime freed its own entries: the pool reset the session the close named. Its log
  //    line can land just after the backend's, so wait for it.
  await until('the pool to reset the session', async () => resets().length > resetsBefore, 10_000)
  const reset = resets().slice(resetsBefore)

  console.log('\nRuntime, from the OpenAB log:')
  for (const line of reset) console.log(`  ${line.trim()}`)
  check('the pool reset the session the close named', reset.length === 1)

  // 3. The conversation nobody archived keeps its own through further sweeps, and answers again
  //    on the same session: no new one is opened for it.
  await new Promise((wait) => setTimeout(wait, SWEEP_MS * 2))
  check('no release for the conversation nobody archived', released(from, kept).length === 0)
  await say(kept, 'still-here')
  check('the idle conversation answered on the session it already had', opened() === 2)

  // 4. Once its last activity is past the runtime's session TTL, the same conversation leaves the
  //    replica without a close, and its next prompt resumes the session it had (#7645).
  const idleFrom = backendLines()
  const idleResets = resets().length

  execFileSync(
    'bun',
    [
      '-e',
      `import { MongoClient } from 'mongodb'
       const client = await new MongoClient(process.argv[1]).connect()
       await client.db('nuphos_e2e').collection('agent_conversations').updateOne(
         { sessionId: process.argv[2] },
         { $set: { lastActiveAt: new Date(Date.now() - Number(process.argv[3])) } },
       )
       await client.close()`,
      stack.mongoUri,
      kept,
      String(PAST_RUNTIME_TTL_MS),
    ],
    { cwd: resolve(import.meta.dirname, '../../apps/backend'), timeout: 10_000 },
  )
  await until(
    'the sweep to release the idle session',
    async () => released(idleFrom, kept).length > 0,
    SWEEP_MS * 3,
  )
  for (const line of released(idleFrom, kept)) console.log(`  ${line}`)
  check('released as idle', released(idleFrom, kept)[0]?.includes('"reason":"idle"') === true)
  check('the runtime kept the idle session: no close, no reset', resets().length === idleResets)
  await say(kept, 'after-idle')
  check('the released conversation answered on the session it had', opened() === 2)

  console.log(`\nAll of the backend's own lines for this archive:`)
  for (const line of backendLog(from).filter((l) => l.includes('openab_session'))) {
    console.log(`  ${line}`)
  }
} catch (error) {
  failed = true
  console.error(error)
} finally {
  await stopAll()
}
process.exit(failed ? 1 : 0)
