// `bun scripts/e2e/run-free-box-delete.ts`: with BOX_FREE_DELETE_AFTER_DAYS set, the sweep deletes
// a free Box nobody started for that many days, keeps one that ran (#6122), and keeps the row of
// one whose machine will not die until a later run kills it (#6149). Data is seeded directly.
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'

import { backendLog } from './backend-log.ts'
import { must } from './binding-access-scenarios.ts'
import { instaboxKill, instaboxMachines } from './instabox-stub.ts'
import { artifacts, stopAll, until } from './processes.ts'
import { startStack } from './stack.ts'

const BACKEND_DIR = resolve(import.meta.dirname, '../../apps/backend')
const DAY_MS = 86_400_000
/** Whoever made the Boxes; no account needs to exist for the sweep. */
const OWNER = '000000000000000000000001'
let failed = false

/** A free Box made `createdDaysAgo`; its team's usage is `samples` ([days ago, vCPUs]). */
function freeBox(
  mongoUri: string,
  teamId: string,
  createdDaysAgo: number,
  samples: [number, number][],
  { running = false, plan = false } = {},
) {
  const deviceId = randomUUID()

  instaboxMachines.set(`nuphos-${deviceId.slice(0, 8)}`, {
    id: `nuphos-${deviceId.slice(0, 8)}`,
    state: running ? 'running' : 'suspended',
    operations: [],
    metadata: { teamId, deviceId, createdBy: OWNER },
  })
  const script = `
    import { MongoClient, ObjectId } from 'mongodb'
    const [uri, teamId, deviceId, owner, created, samples, plan] = process.argv.slice(1)
    const now = Date.now()
    const ago = (days) => new Date(now - Number(days) * ${String(DAY_MS)})
    const client = await new MongoClient(uri).connect()
    const db = client.db('nuphos_e2e')
    if (plan === 'true')
      await db.collection('teams').insertOne({ _id: new ObjectId(teamId), name: 'Plan', boxVcpuLimit: 8 })
    await db.collection('agent_devices').insertOne({
      userId: owner, deviceId, label: 'Computer 1', platform: 'linux', allowLocalExec: true,
      box: { provider: 'instabox', teamId, createdBy: owner, vcpus: 2, sandboxId: 'nuphos-' + deviceId.slice(0, 8) },
      createdAt: ago(created), updatedAt: ago(created), lastSeenAt: ago(created),
    })
    for (const [daysAgo, usedVcpus] of JSON.parse(samples)) {
      const at = ago(daysAgo)
      await db.collection('box_usage_samples').insertOne({
        _id: teamId + ':' + at.toISOString().slice(0, 16), teamId, at, usedVcpus, limitVcpus: 2,
      })
    }
    await client.close()`

  execFileSync(
    'bun',
    [
      '-e',
      script,
      mongoUri,
      teamId,
      deviceId,
      OWNER,
      String(createdDaysAgo),
      JSON.stringify(samples),
      String(plan),
    ],
    { cwd: BACKEND_DIR, timeout: 10_000 },
  )

  return deviceId
}

/** The Box rows of these devices still in the database. */
function remaining(mongoUri: string, deviceIds: string[]): string[] {
  const script = `
    import { MongoClient } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    const rows = await client.db('nuphos_e2e').collection('agent_devices')
      .find({ deviceId: { $in: JSON.parse(process.argv[2]) } }).toArray()
    console.log(JSON.stringify(rows.map((row) => row.deviceId)))
    await client.close()`

  return JSON.parse(
    execFileSync('bun', ['-e', script, mongoUri, JSON.stringify(deviceIds)], {
      cwd: BACKEND_DIR,
      encoding: 'utf8',
      timeout: 10_000,
    }),
  ) as string[]
}

try {
  console.log(`Artifacts: ${artifacts}`)
  const stack = await startStack({
    boxes: true,
    freeBox: true,
    backendStub: {
      preload: resolve(import.meta.dirname, 'cli-release-stub.ts'),
      env: { BOX_FREE_DELETE_AFTER_DAYS: '7' },
    },
  })

  // One Box per team: the unused one goes; the rest are kept for the reason each is named after.
  const team = () => randomBytes(12).toString('hex')
  const unused = freeBox(stack.mongoUri, team(), 8, [[8, 0]])
  const ranRecently = freeBox(stack.mongoUri, team(), 8, [
    [3, 2],
    [2.9, 0],
  ])
  const young = freeBox(stack.mongoUri, team(), 2, [])
  const onPlan = freeBox(stack.mongoUri, team(), 8, [[8, 0]], { plan: true })
  const running = freeBox(stack.mongoUri, team(), 8, [[8, 0]], { running: true })

  // The sweep runs each minute; without Redis every replica's claim succeeds. The stub first
  // refuses kills, as instabox does with an expired key (#3733).
  instaboxKill.refuse = true
  await until(
    'the sweep to fail to kill the unused Box',
    async () => backendLog().some((line) => line.includes('agent.box.free_delete_failed')),
    3 * 60_000,
  )
  must(
    remaining(stack.mongoUri, [unused]).length === 1,
    'the unused Box to keep its row while its machine runs',
  )
  must(
    [...instaboxMachines.values()].some((machine) => machine.metadata?.deviceId === unused),
    'the unused Box to keep its machine',
  )
  must(
    !backendLog().some((line) => line.includes('agent.box.free_deleted')),
    'no free_deleted event while the kill fails',
  )

  instaboxKill.refuse = false
  // The row goes before the event is logged, so wait for both.
  await until(
    'the unused free Box to be deleted',
    async () =>
      !remaining(stack.mongoUri, [unused]).length &&
      backendLog().some((line) => line.includes('agent.box.free_deleted')),
    3 * 60_000,
  )
  must(
    remaining(stack.mongoUri, [ranRecently, young, onPlan, running]).length === 4,
    'the Boxes that ran 3 days ago, were made 2 days ago, are on a plan, or are running to be kept',
  )
  const deleted = backendLog().filter((line) => line.includes('agent.box.free_deleted'))

  console.log(deleted.join('\n'))
  must(
    deleted.length === 1 && deleted[0].includes(unused),
    'one free_deleted event, for the unused Box',
  )
  must(
    ![...instaboxMachines.values()].some((machine) => machine.metadata?.deviceId === unused),
    'the machine of the unused Box to be gone',
  )
  console.log('PASS an unused free Box is deleted once its machine is killed; one that ran is kept')
} catch (error) {
  failed = true
  console.error(error)
  console.error(`FAIL: logs are in ${artifacts}`)
} finally {
  await stopAll()
}
process.exit(failed ? 1 : 0)
