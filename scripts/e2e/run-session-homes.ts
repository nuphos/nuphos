// An archived Task's home on its computer goes with its Triggers, and only that Task's (#4265,
// #4354); one moved to another agent on that computer keeps it (#5465). All fictional, on a stack of
// its own: restarting its backend for the sweep touches no other scenario.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import { nuphosSessionHomeEnv } from '../../apps/runtime/image/session-home.mjs'

import { inDatabase } from './agent-sign-in-scenarios.ts'
import { client, must } from './binding-access-scenarios.ts'
import { artifacts, logPath, stopAll, until } from './processes.ts'
import { startSecondComputer } from './second-computer.ts'
import { startStack } from './stack.ts'
import { fixtureBundle } from './tunnel-scenarios.ts'

import type { Stack } from './stack.ts'

type Home = { sessionId: string; home: string }

/** The home a Task's agent makes on the computer, as the adapter makes it, in each generation. */
const homeOf = (sessionId: string, computerHome: string, epoch = '0') =>
  (
    nuphosSessionHomeEnv(
      { NUPHOS_SESSION_ID: sessionId, NUPHOS_SESSION_HOME_EPOCH: epoch },
      { HOME: computerHome },
    ) as { HOME: string }
  ).HOME

/** A Task on the computer, with the home its agent made there; a sub-Task names its parent. */
function task(
  stack: Stack,
  ownerId: string,
  deviceId: string,
  computerHome: string,
  parentSessionId?: string,
): Home {
  const sessionId = `e2e-home-${randomUUID()}`
  const home = homeOf(sessionId, computerHome)

  inDatabase(
    stack.mongoUri,
    `const now = new Date()
    await db.collection('agent_conversations').insertOne({ sessionId: process.argv[2],
      teamId: process.argv[3], userId: process.argv[4], runtimeId: process.argv[5],
      agentRuntime: 'claude-code', title: 'E2E session home', messageCount: 0,
      createdAt: now, updatedAt: now, lastActiveAt: now,
      ...(process.argv[6] ? { parentSessionId: process.argv[6] } : {}) })`,
    sessionId,
    stack.teamId,
    ownerId,
    `local_${ownerId}_${deviceId}`,
    parentSessionId ?? '',
  )

  return { sessionId, home }
}

/** Claude Code installed and signed in on the computer, as fixture-claude.mjs's sign-in leaves it. */
const signedIn = (ownerId: string) => (home: string, agentHome: string) => {
  const bin = join(home, '.local', 'bin')
  const config = join(agentHome, 'users', ownerId, 'claude-home')

  mkdirSync(bin, { recursive: true })
  copyFileSync(join(import.meta.dirname, 'fixture-claude.mjs'), join(bin, 'claude'))
  chmodSync(join(bin, 'claude'), 0o755)
  mkdirSync(config, { recursive: true })
  writeFileSync(
    join(config, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'e2e', subscriptionType: 'max' } }),
  )
}

/** Codex as well, ahead of any installed where the suite runs, with the owner's login to link. */
function withCodex(bundle: string, bin: string, prepare: ReturnType<typeof signedIn>) {
  const manifestPath = join(bundle, 'manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { adapters: object }

  // The fixture agent stands in for Codex too.
  cpSync(join(bundle, 'adapters', 'claude-code'), join(bundle, 'adapters', 'codex'), {
    recursive: true,
  })
  manifest.adapters = { ...manifest.adapters, codex: { entry: 'agent.mjs', version: 'e2e' } }
  writeFileSync(manifestPath, JSON.stringify(manifest))

  return {
    runtimeDir: bundle,
    env: { PATH: `${bin}:${process.env.PATH ?? ''}` },
    prepare: (home: string, agentHome: string) => {
      prepare(home, agentHome)
      mkdirSync(bin, { recursive: true })
      mkdirSync(join(home, '.codex'), { recursive: true })
      copyFileSync(join(import.meta.dirname, 'fixture-codex.mjs'), join(bin, 'codex'))
      chmodSync(join(bin, 'codex'), 0o755)
      writeFileSync(join(home, '.codex', 'auth.json'), '{"tokens":{"access_token":"e2e"}}')
    },
  }
}

function reclaimedAt(stack: Stack, { sessionId }: Home): string {
  return inDatabase(
    stack.mongoUri,
    `const row = await db.collection('agent_conversations').findOne({ sessionId: process.argv[2] })
    console.log(row?.sessionHomeReclaimedAt?.toISOString() ?? '')`,
    sessionId,
  )
}

const MOVED_QUEUE = `const row = await db.collection('agent_conversations').findOne({ sessionId:
  process.argv[2] })
console.log(row?.archiveHomePendingEpochs?.length ?? 0)`

let failed = false

try {
  console.log(`Artifacts: ${artifacts}`)
  const stack = await startStack()
  const owner = client(stack.apiUrl, stack.token)
  const me = (await owner('GET', '/auth/me')).body as { user?: { id: string }; id?: string }
  const ownerId = me.user?.id ?? me.id ?? ''
  const archive = async ({ sessionId }: Home, archived = true) => {
    const response = await owner('PATCH', `/agent/conversations/${sessionId}/archive`, {
      teamId: stack.teamId,
      archived,
    })

    must(response.status < 300, `archiving to be taken, got ${String(response.status)}`)
  }
  const trigger = async ({ sessionId }: Home, enabled: boolean) => {
    const created = await owner('POST', '/agent/triggers', {
      teamId: stack.teamId,
      targetSessionId: sessionId,
      name: `E2E ${enabled ? 'enabled' : 'disabled'} Trigger`,
      triggerType: 'cron',
      cronExpression: '0 * * * *',
      messageTemplate: 'E2E check',
      enabled,
    })

    must(created.status < 300, `the Trigger to be created, got ${String(created.status)}`)

    return (created.body as { id: string }).id
  }
  const triggersOf = async ({ sessionId }: Home) => {
    const listed = await owner(
      'GET',
      `/agent/triggers?teamId=${stack.teamId}&targetSessionId=${sessionId}`,
    )

    return (listed.body as { id: string }[]).map(({ id }) => id).sort()
  }

  // The real `nuphos agent` host, whose session-homes job #4267 points at this HOME.
  const computer = await startSecondComputer(
    stack,
    'E2E homes mini',
    withCodex(fixtureBundle(stack, 'homes'), join(artifacts, 'homes-bin'), signedIn(ownerId)),
  )
  const away = await startSecondComputer(stack, 'E2E homes away', {
    runtimeDir: fixtureBundle(stack, 'homes-away'),
    prepare: signedIn(ownerId),
  })
  const online = (label: string, times = 1) =>
    until(
      `${label} to have Claude Code online`,
      async () =>
        readFileSync(logPath(`computer-${label}`), 'utf8').split('Claude Code: online').length >
        times,
    )

  // Signed out, a computer gives the backend no control channel and nothing is reclaimed.
  for (const label of ['E2E homes mini', 'E2E homes away']) await online(label)
  await until('E2E homes mini to have Codex online', async () =>
    readFileSync(logPath('computer-E2E homes mini'), 'utf8').includes('Codex: online'),
  )
  const target = task(stack, ownerId, computer.deviceId, computer.home)
  const child = task(stack, ownerId, computer.deviceId, computer.home, target.sessionId)
  const control = task(stack, ownerId, computer.deviceId, computer.home)
  const offline = task(stack, ownerId, away.deviceId, away.home)
  const moved = task(stack, ownerId, computer.deviceId, computer.home)
  const work = join(moved.home, 'project', 'edit-list.txt')
  const controlTriggers = [await trigger(control, true)]

  await trigger(target, true)
  await trigger(target, false)
  await trigger(child, true)
  must(
    (await triggersOf(target)).length === 2,
    'the Task to have an enabled and a disabled Trigger',
  )
  await away.stop()
  // A job looking in another HOME answers "absent" and the backend took that as removed: each
  // home is there first, so only removing it can pass.
  for (const { home } of [target, child, control, offline, moved])
    must(existsSync(home), `${home} to exist`)
  // A process a turn left running, as a dev server or an agent's children: archiving ends the
  // archived Task's, not another Task's.
  const leftover = (home: string) => {
    const proc = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600_000)'], {
      env: { HOME: home, PATH: process.env.PATH ?? '' },
      detached: true,
      stdio: 'ignore',
    })

    proc.unref()

    return proc
  }
  const ended = (proc: ReturnType<typeof leftover>) =>
    proc.exitCode !== null || proc.signalCode !== null
  const archivedLeftover = leftover(target.home)
  const otherLeftover = leftover(control.home)
  // Work done on Claude Code, then the Task moves to Codex on the same computer (#5465).
  mkdirSync(join(moved.home, 'project'), { recursive: true })
  writeFileSync(work, 'hours of work\n')
  const switched = await owner('POST', `/agent/conversations/${moved.sessionId}/runtime`, {
    runtimeId: `local_${ownerId}_${computer.deviceId}_codex`,
  })

  must(switched.status < 300, `the move to Codex to be taken, got ${String(switched.status)}`)
  await archive(target)
  await archive(offline)

  // Archiving removes the Task's Triggers at once; the sweep, a minute after the backend
  // starts, removes its home while its computer is online (#4629).
  must((await triggersOf(target)).length === 0, "the archived Task's Triggers to be deleted")
  must((await triggersOf(child)).length === 0, 'the Triggers of a sub-Task archived with it to go')
  must(
    JSON.stringify(await triggersOf(control)) === JSON.stringify(controlTriggers),
    "the other Task's Trigger to be kept",
  )
  must(existsSync(target.home), "the archived Task's home to be left to the sweep")
  must(!reclaimedAt(stack, target), 'the archived Task not to be marked reclaimed before the sweep')
  await stack.restartBackend()
  await until(
    "the archived Task's home and its sub-Task's to be removed from the computer",
    async () =>
      !existsSync(target.home) &&
      !existsSync(child.home) &&
      ended(archivedLeftover) &&
      Boolean(reclaimedAt(stack, target)) &&
      // The moved Task's queue is drained after the archived one's.
      inDatabase(stack.mongoUri, MOVED_QUEUE, moved.sessionId) === '0',
    180_000,
  )
  must(Boolean(reclaimedAt(stack, target)), 'the archived Task to be marked reclaimed')
  must(existsSync(control.home), "the other Task's home on that computer to be kept")
  must(!ended(otherLeftover), "the other Task's running process to be left alone")
  otherLeftover.kill()
  console.log('PASS archiving ends what the Task left running, and only that Task')
  must(existsSync(work), 'a Task moved to Codex on the same computer to keep its home and work')
  must(!reclaimedAt(stack, control), 'the Task still in use not to be marked reclaimed')
  must(existsSync(offline.home), 'the home on the computer that is off to be kept')
  must(!reclaimedAt(stack, offline), 'a computer that is off not to be marked reclaimed')

  // Restored, each Task works in a new home generation, made here as its next turn makes it;
  // the one on the computer that is off is restored before its late reclaim arrives.
  await archive(target, false)
  await archive(offline, false)
  const restored = homeOf(target.sessionId, computer.home, '1')
  const restoredAway = homeOf(offline.sessionId, away.home, '1')
  const kept = [await trigger(target, true)]

  must(restored !== target.home, 'the restored Task to get a new home')
  for (const home of [restored, restoredAway]) mkdirSync(home, { recursive: true })

  // The computer that was off comes back; the sweep, a minute after the backend starts,
  // reclaims the home archived while it was off.
  await away.start()
  await online('E2E homes away', 2)
  await stack.restartBackend()
  // Restored since, the Task is not marked reclaimed by that older generation: watch the home.
  await until(
    'the home archived while its computer was off to be removed',
    async () => !existsSync(offline.home),
    180_000,
  )
  must(existsSync(restoredAway), 'a late reclaim to leave the home restored meanwhile')
  must(existsSync(restored), "the restored Task's new home to be kept by the sweep")
  must(
    JSON.stringify(await triggersOf(target)) === JSON.stringify(kept),
    'a Trigger made after restoring to be kept by the sweep',
  )
  must(existsSync(control.home), "the other Task's home to be kept by the sweep")
  console.log('PASS an archived Task’s home and Triggers go with its sub-Task’s, and only theirs')
  console.log('PASS a restored Task keeps its new home and Triggers through the sweep')
  console.log('PASS archive, restore, then a late reclaim removes only the archived generation')
  console.log('PASS a Task moved to another agent on the same computer keeps its home')

  // A computer from before generations ran the restored Task's turn in its first home;
  // archived again, only generation 1 is queued, and the sweep removes both (#4723).
  const before = reclaimedAt(stack, target)

  mkdirSync(target.home, { recursive: true })
  await archive(target)
  await stack.restartBackend()
  await until(
    "the archived Task's home of each generation to be removed",
    async () =>
      !existsSync(target.home) && !existsSync(restored) && reclaimedAt(stack, target) > before,
    180_000,
  )
  must(existsSync(control.home), "the other Task's home to be kept by the sweep")
  console.log('PASS archived again, a home an older computer used goes with the queued generation')
  await computer.stop()
  await away.stop()
} catch (error) {
  failed = true
  console.error(error)
} finally {
  await stopAll()
}
process.exit(failed ? 1 : 0)
