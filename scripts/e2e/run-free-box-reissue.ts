// `bun scripts/e2e/run-free-box-reissue.ts`: the sweep deletes an old, unused free Box (#6122); listing
// teams brings it back once, with no OpenRouter key, and the next sweeps keep it (#6123). A user with a
// computer of their own, or a team with a plan, gets none.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'

import { backendLog } from './backend-log.ts'
import { client, must } from './binding-access-scenarios.ts'
import { instaboxExec, instaboxKill, instaboxMachines, instaboxUpdate } from './instabox-stub.ts'
import { artifacts, stopAll, until } from './processes.ts'
import { startStack } from './stack.ts'

const BACKEND_DIR = resolve(import.meta.dirname, '../../apps/backend')
const DAY_MS = 86_400_000
const SWEEP_MS = 5_000
// This instabox never answers a Box's idle pause or install, which the SDK gives up on after
// about a minute each; only then does the host start and join.
const JOIN_WAIT_MS = 5 * 60_000
const tunnels: WebSocket[] = []
let failed = false

type Box = { deviceId: string; userId: string; keyHash: string | null }

/** Runs `script` with the MongoDB driver against the stack's database; returns its output. */
function mongo(mongoUri: string, script: string, ...args: string[]): string {
  const body = `
    import { MongoClient, ObjectId } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    const db = client.db('nuphos_e2e')
    const devices = db.collection('agent_devices')
    const args = process.argv.slice(2)
    ${script}
    await client.close()`

  return execFileSync('bun', ['-e', body, mongoUri, ...args], {
    cwd: BACKEND_DIR,
    encoding: 'utf8',
    timeout: 10_000,
  })
}

/** The team's Boxes, with the OpenRouter key each was given, if any. */
function teamBoxes(mongoUri: string, teamId: string): Box[] {
  return JSON.parse(
    mongo(
      mongoUri,
      `const rows = await devices.find({ 'box.teamId': args[0] }).toArray()
       console.log(JSON.stringify(rows.map((row) => ({
         deviceId: row.deviceId, userId: row.userId, keyHash: row.box.openRouterKeyHash ?? null,
       }))))`,
      teamId,
    ),
  ) as Box[]
}

/** What the host does with its join token: joins, then opens its tunnel and reports. */
async function join(apiUrl: string, token: string) {
  const joined = await fetch(`${apiUrl}/auth/devices/join`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, label: 'Computer 1', platform: 'linux' }),
  })
  const { deviceId, credential } = (await joined.json()) as { deviceId: string; credential: string }
  const tunnel = new WebSocket(
    `${apiUrl.replace(/^http/, 'ws')}/agent/devices/${deviceId}/runtime-tunnel`,
    { headers: { authorization: `Bearer ${credential}` } } as unknown as string[],
  )

  tunnels.push(tunnel)
  tunnel.addEventListener('message', () => tunnel.send(JSON.stringify({ t: 'pong' })))
  tunnel.addEventListener('open', () =>
    tunnel.send(JSON.stringify({ t: 'status', status: { agents: {} } })),
  )
}

try {
  console.log(`Artifacts: ${artifacts}`)
  const stack = await startStack({
    boxes: true,
    freeBox: true,
    backendStub: {
      preload: resolve(import.meta.dirname, 'openrouter-stub.ts'),
      env: {
        COMPUTER_FREE_DELETE_AFTER_DAYS: '7',
        OPENROUTER_MANAGEMENT_KEY: 'e2e',
        E2E_SWEEP_MS: String(SWEEP_MS),
      },
    },
  })

  // instabox kills a deleted Box's machine, as in production; one it kept would still be the
  // team's one free computer, and no Box could be made in its place.
  instaboxKill.refuse = false
  instaboxUpdate.answer = true
  // Each Box's host joins as soon as it is started, as on a real machine.
  instaboxExec.onRun = (_cmd, envs) => {
    if (envs.NUPHOS_JOIN_TOKEN) void join(stack.apiUrl, envs.NUPHOS_JOIN_TOKEN)

    return 0
  }

  /** Once the Box has joined, so its setup, and any OpenRouter key it was to get, is done. */
  const joined = (label: string, deviceId: string) =>
    until(
      label,
      async () =>
        backendLog().some(
          (line) => line.includes('agent.box.provisioned') && line.includes(deviceId),
        ),
      JOIN_WAIT_MS,
    )

  /** A new account with its first team, once that team's free Box has joined. */
  const newUser = async (name: string) => {
    const email = `e2e-free-box-reissue-${name}-${String(Date.now())}@example.com`
    const anonymous = client(stack.apiUrl, '')

    await anonymous('POST', '/auth/email/request-code', { email })
    await until('the sign-in code to be logged', async () => stack.signInCode(email))
    const verified = await anonymous('POST', '/auth/email/verify-code', {
      email,
      code: stack.signInCode(email),
    })
    const as = client(stack.apiUrl, (verified.body as { token: string }).token)
    const team = await as('POST', '/teams', { name })

    must(team.status < 300, `the workspace to be made, got ${team.text}`)
    const teamId = (team.body as { team: { id: string } }).team.id

    await until(`${name}'s free Box`, async () => teamBoxes(stack.mongoUri, teamId).length === 1)
    await joined(`${name}'s free Box to join`, teamBoxes(stack.mongoUri, teamId)[0].deviceId)
    const [box] = teamBoxes(stack.mongoUri, teamId)

    return { as, teamId, box }
  }
  const removeBoxes = (teamId: string) =>
    mongo(stack.mongoUri, `await devices.deleteMany({ 'box.teamId': args[0] })`, teamId)

  const [reissued, ownComputer, onPlan] = await Promise.all(
    ['reissued', 'own-computer', 'plan'].map(newUser),
  )

  must(Boolean(reissued.box.keyHash), 'the first free Box to carry the OpenRouter gift')

  // A computer of the user's own, and a team with its own plan: neither is given a Box back.
  mongo(
    stack.mongoUri,
    `await devices.insertOne({ userId: args[0], deviceId: args[1], label: 'My Mac', platform: 'darwin',
       allowLocalExec: true, createdAt: new Date(), updatedAt: new Date(), lastSeenAt: new Date() })`,
    ownComputer.box.userId,
    randomUUID(),
  )
  removeBoxes(ownComputer.teamId)
  mongo(
    stack.mongoUri,
    `await db.collection('teams').updateOne({ _id: new ObjectId(args[0]) }, { $set: { boxVcpuLimit: 8 } }, { upsert: true })`,
    onPlan.teamId,
  )
  removeBoxes(onPlan.teamId)

  // Made 8 days ago, paused, and its team never ran: the sweep deletes it.
  for (const machine of instaboxMachines.values()) {
    if (machine.metadata?.teamId === reissued.teamId) machine.state = 'suspended'
  }
  mongo(
    stack.mongoUri,
    `await devices.updateMany({ 'box.teamId': args[0] }, { $set: { createdAt: new Date(Date.now() - 8 * ${String(DAY_MS)}) } })
     await db.collection('box_usage_samples').deleteMany({ teamId: args[0] })`,
    reissued.teamId,
  )
  await until(
    'the sweep to delete the unused free Box',
    async () => !teamBoxes(stack.mongoUri, reissued.teamId).length,
    3 * 60_000,
  )
  must(
    ![...instaboxMachines.values()].some((machine) => machine.metadata?.teamId === reissued.teamId),
    "the deleted Box's machine, disk included, to be gone",
  )

  for (const user of [reissued, ownComputer, onPlan]) {
    must((await user.as('GET', '/teams')).status === 200, 'the teams to be listed')
  }
  await until(
    'the free Box to come back',
    async () => teamBoxes(stack.mongoUri, reissued.teamId).length === 1,
    60_000,
  )
  await joined('the new Box to join', teamBoxes(stack.mongoUri, reissued.teamId)[0].deviceId)
  const [second] = teamBoxes(stack.mongoUri, reissued.teamId)

  must(second.deviceId !== reissued.box.deviceId, 'a new Box, not the deleted one')
  must(second.keyHash === null, 'no OpenRouter key on the Box given back')
  await reissued.as('GET', '/teams')
  await reissued.as('GET', '/teams')
  // Past two more sweeps: the new Box is less than 7 days old, so it stays.
  await new Promise((done) => setTimeout(done, 2.5 * SWEEP_MS))
  must(
    JSON.stringify(teamBoxes(stack.mongoUri, reissued.teamId)) === JSON.stringify([second]),
    'listing again and the next sweeps to keep exactly the new Box',
  )
  must(
    !teamBoxes(stack.mongoUri, ownComputer.teamId).length &&
      !teamBoxes(stack.mongoUri, onPlan.teamId).length,
    'no Box for a user with a computer of their own, or for a team with a plan',
  )
  const events = (name: string) => backendLog().filter((line) => line.includes(name))
  const given = events('agent.box.free_reissued')
  const deleted = events('agent.box.free_deleted')

  console.log([...deleted, ...given].join('\n'))
  must(
    given.length === 1 && given[0].includes(reissued.teamId),
    'one free_reissued event, for the team left with no computer',
  )
  must(
    deleted.length === 1 && deleted[0].includes(reissued.box.deviceId),
    'one free_deleted event, for the first Box',
  )
  console.log(
    'PASS the sweep deletes an unused free Box; it comes back once, without a key, and stays',
  )
} catch (error) {
  failed = true
  console.error(error)
  console.error(`FAIL: logs are in ${artifacts}`)
} finally {
  for (const tunnel of tunnels) tunnel.close()
  await stopAll()
}
process.exit(failed ? 1 : 0)
