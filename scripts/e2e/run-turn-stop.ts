// What a Stop and an archive end when they come during a turn whose agent ignores session/cancel,
// with a tool in its process group and a daemonized process out of it. All fictional, on a stack
// of its own. Prints what it observed.
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { inDatabase } from './agent-sign-in-scenarios.ts'
import { client, must } from './binding-access-scenarios.ts'
import { artifacts, logPath, stopAll, until } from './processes.ts'
import { startSecondComputer } from './second-computer.ts'
import { signedIn } from './session-home-fixtures.ts'
import { startStack } from './stack.ts'
import { fixtureBundle } from './tunnel-scenarios.ts'

type Pids = { agent: number; tool: number; daemon: number; home: string }

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)

    return true
  } catch {
    return false
  }
}
const sleep = async (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
let failed = false
const left: number[] = []

try {
  console.log(`Artifacts: ${artifacts}`)
  const stack = await startStack()
  const owner = client(stack.apiUrl, stack.token)
  const me = (await owner('GET', '/auth/me')).body as { user?: { id: string }; id?: string }
  const ownerId = me.user?.id ?? me.id ?? ''
  const computer = await startSecondComputer(stack, 'E2E stop mini', {
    runtimeDir: fixtureBundle(stack, 'stop'),
    prepare: signedIn(ownerId),
  })

  await until('Claude Code online on the computer', async () =>
    readFileSync(logPath('computer-E2E stop mini'), 'utf8').includes('Claude Code: online'),
  )

  /** A Task on the computer with a turn in flight: its agent, tool and daemonized process. */
  const startTurn = async (label: string) => {
    const sessionId = `e2e-stop-${randomUUID()}`

    inDatabase(
      stack.mongoUri,
      `const now = new Date()
      await db.collection('agent_conversations').insertOne({ sessionId: process.argv[2],
        teamId: process.argv[3], userId: process.argv[4], runtimeId: process.argv[5],
        agentRuntime: 'claude-code', title: 'E2E stop', messageCount: 0,
        createdAt: now, updatedAt: now, lastActiveAt: now })`,
      sessionId,
      stack.teamId,
      ownerId,
      `local_${ownerId}_${computer.deviceId}`,
    )
    void fetch(`${stack.apiUrl}/agent/chat`, {
      method: 'POST',
      headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        id: sessionId,
        teamId: stack.teamId,
        messages: [
          {
            id: randomUUID(),
            role: 'user',
            parts: [{ type: 'text', text: `Work E2E_STUBBORN E2E_DELIVERY:${label}` }],
          },
        ],
      }),
    })
      .then(async (response) => response.text())
      .catch(() => undefined)
    const file = join(dirname(stack.acpLog), `${label}.pids.json`)

    await until(`the ${label} turn to start its processes`, async () => existsSync(file), 90_000)
    const pids = JSON.parse(readFileSync(file, 'utf8')) as Pids

    left.push(pids.agent, pids.tool, pids.daemon)
    for (const [name, pid] of Object.entries({ agent: pids.agent, tool: pids.tool, daemon: pids.daemon }))
      must(alive(pid), `the ${label} ${name} to run`)
    must(pids.home.startsWith(join(computer.home, '.nuphos', 'session-homes')), `the ${label} tools to run in the session home, got ${pids.home}`)
    console.log(`${label}: running, HOME=${pids.home}`)

    return { sessionId, pids }
  }
  /** Polls each process for `seconds` and prints when it ended, or that it still ran. */
  const watch = async (label: string, { agent, tool, daemon }: Pids, seconds: number) => {
    const ended: Record<string, number | null> = { agent: null, tool: null, daemon: null }
    const began = Date.now()

    while (Date.now() - began < seconds * 1000) {
      for (const [name, pid] of Object.entries({ agent, tool, daemon }))
        if (ended[name] === null && !alive(pid)) ended[name] = (Date.now() - began) / 1000
      if (Object.values(ended).every((value) => value !== null)) break
      await sleep(250)
    }
    console.log(
      `RESULT ${label}: ${Object.entries(ended)
        .map(([name, at]) => `${name}=${at === null ? `still running after ${String(seconds)}s` : `ended at ${at.toFixed(1)}s`}`)
        .join(', ')}`,
    )

    return ended
  }

  // 1. Stop during the turn.
  const stopped = await startTurn('stop-turn')
  const stop = await owner('POST', `/agent/conversations/${stopped.sessionId}/cancel-runtime`, {
    teamId: stack.teamId,
  })

  console.log(`Stop answered ${String(stop.status)} ${JSON.stringify(stop.body)}`)
  await watch('stop during a turn', stopped.pids, 180)

  // 2. Archive during the turn, then the sweep that follows a backend restart.
  const archived = await startTurn('archive-turn')
  const archive = await owner('PATCH', `/agent/conversations/${archived.sessionId}/archive`, {
    teamId: stack.teamId,
    archived: true,
  })

  console.log(`Archive answered ${String(archive.status)}`)
  await watch('archive during a turn', archived.pids, 180)
  await stack.restartBackend()
  try {
    await until(
      'the archived Task home to be removed by the sweep',
      async () => !existsSync(archived.pids.home),
      180_000,
    )
  } catch {
    console.log('the archived home was still there after the sweep')
  }
  console.log(
    `RESULT after the sweep: home ${existsSync(archived.pids.home) ? 'kept' : 'removed'}, ` +
      `agent ${alive(archived.pids.agent) ? 'running' : 'ended'}, ` +
      `tool ${alive(archived.pids.tool) ? 'running' : 'ended'}, ` +
      `daemon ${alive(archived.pids.daemon) ? 'running' : 'ended'}`,
  )
  await computer.stop()
} catch (error) {
  failed = true
  console.error(error)
} finally {
  for (const pid of left)
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // Already ended.
    }
  await stopAll()
}
process.exit(failed ? 1 : 0)
