// #5002, with `bun scripts/e2e/run-session-release.ts`: archiving a conversation hands its runtime
// session back, and an idle one nobody archived keeps its own. Real backend, MongoDB and OpenAB with
// the scripted agent, so the close goes through the gateway and the pool.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { backendLines, backendLog } from './backend-log.ts'
import { client, must } from './binding-access-scenarios.ts'
import { artifacts, logPath, stopAll, until } from './processes.ts'
import { startStack } from './stack.ts'

// The replica's holder pass, which is what releases the sessions.
const SWEEP_MS = 20_000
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
  // One JSON line per session the fixture agent opened, which is what counts them.
  const opened = () =>
    readFileSync(stack.acpLog, 'utf8')
      .split('\n')
      .filter((line) => line.includes('"event":"session"')).length
  const released = (from: number, id: string) =>
    backendLog(from).filter(
      (line) => line.includes('"agent.openab_session.released"') && line.includes(id),
    )
  const resets = () =>
    readFileSync(logPath('openab-first'), 'utf8')
      .split('\n')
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

  // 2. The runtime freed its own entries: the pool reset the session the close named.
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
