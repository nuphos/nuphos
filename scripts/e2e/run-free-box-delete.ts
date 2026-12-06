// `bun scripts/e2e/run-free-box-delete.ts`: with BOX_FREE_DELETE_AFTER_DAYS set, the free Box sweep
// deletes a free Box nobody started for that many days and keeps one that ran (#6122). Only the
// database and the instabox stub can make a Box old and paused, so each is written there.
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'

import { backendLog } from './backend-log.ts'
import { must } from './binding-access-scenarios.ts'
import { instaboxMachines } from './instabox-stub.ts'
import { artifacts, stopAll, until } from './processes.ts'
import { startStack } from './stack.ts'

const BACKEND_DIR = resolve(import.meta.dirname, '../../apps/backend')
const DAY_MS = 86_400_000
/** Whoever made the Boxes; no account needs to exist for the sweep. */
const OWNER = '000000000000000000000001'
let failed = false

/** A paused free Box of `teamId`, made `createdDaysAgo`, whose team's usage is `samples` ([days ago, vCPUs]). */
function freeBox(
  mongoUri: string,
  teamId: string,
  createdDaysAgo: number,
  samples: [number, number][],
) {
  const deviceId = randomUUID()

  instaboxMachines.set(`nuphos-${deviceId.slice(0, 8)}`, {
    id: `nuphos-${deviceId.slice(0, 8)}`,
    state: 'suspended',
    operations: [],
    metadata: { teamId, deviceId, createdBy: OWNER },
  })
  const script = `
    import { MongoClient } from 'mongodb'
    const [uri, teamId, deviceId, owner, created, samples] = process.argv.slice(1)
    const now = Date.now()
    const ago = (days) => new Date(now - Number(days) * ${String(DAY_MS)})
    const client = await new MongoClient(uri).connect()
    const db = client.db('nuphos_e2e')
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

  // Teams without a plan of their own; each has only its paused free Box.
  const team = () => randomBytes(12).toString('hex')
  const unused = freeBox(stack.mongoUri, team(), 8, [[8, 0]])
  const ranRecently = freeBox(stack.mongoUri, team(), 8, [
    [3, 2],
    [2.9, 0],
  ])
  const young = freeBox(stack.mongoUri, team(), 2, [])

  // The sweep runs each minute; without Redis every replica's claim succeeds.
  await until(
    'the unused free Box to be deleted',
    async () => !remaining(stack.mongoUri, [unused]).length,
    3 * 60_000,
  )
  must(
    remaining(stack.mongoUri, [ranRecently, young]).length === 2,
    'the free Box that ran 3 days ago and the one made 2 days ago to be kept',
  )
  const deleted = backendLog().filter((line) => line.includes('agent.box.free_deleted'))

  console.log(deleted.join('\n'))
  must(
    deleted.length === 1 && deleted[0].includes(unused),
    'one free_deleted event, for the unused Box',
  )
  console.log('PASS a free Box nobody started for 7 days is deleted; one that ran is kept')
} catch (error) {
  failed = true
  console.error(error)
  console.error(`FAIL: logs are in ${artifacts}`)
} finally {
  await stopAll()
}
process.exit(failed ? 1 : 0)
