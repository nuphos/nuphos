// `bun scripts/e2e/run-free-box-delete.ts`: with COMPUTER_FREE_DELETE_AFTER_DAYS set, the sweep deletes
// a free Box nobody started for that many days, keeps one that ran (#6122), keeps the row of one
// whose machine will not die (#6149) and one whose team is starting a Box (#6175). Data is seeded.
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'

import { backendLog } from './backend-log.ts'
import { must } from './binding-access-scenarios.ts'
import { instaboxKill, instaboxMachines } from './instabox-stub.ts'
import { artifacts, stopAll, until } from './processes.ts'
import { startStack } from './stack.ts'

import type { Stack } from './stack.ts'

const BACKEND_DIR = resolve(import.meta.dirname, '../../apps/backend')
const DAY_MS = 86_400_000
/** Whoever made the Boxes; no account needs to exist for the sweep. */
const OWNER = '000000000000000000000001'
let failed = false

/** A free Box made `createdDaysAgo`; its team's usage is `samples` ([days ago, vCPUs]). `leased`
 * teams hold the start lease, as a team resuming a Box does. */
function freeBox(
  mongoUri: string,
  teamId: string,
  createdDaysAgo: number,
  samples: [number, number][],
  { running = false, plan = false, leased = false, teamDoc = true } = {},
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
    const [uri, teamId, deviceId, owner, created, samples, plan, leased, teamDoc] = process.argv.slice(1)
    const now = Date.now()
    const ago = (days) => new Date(now - Number(days) * ${String(DAY_MS)})
    const client = await new MongoClient(uri).connect()
    const db = client.db('nuphos_e2e')
    if (teamDoc === 'true') await db.collection('teams').insertOne({
      _id: new ObjectId(teamId), name: 'Team',
      ...(plan === 'true' ? { boxVcpuLimit: 8 } : {}),
      ...(leased === 'true' ? { boxStartLease: { token: 'resume', until: ago(-1) } } : {}),
    })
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
      String(leased),
      String(teamDoc),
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

/** The device ids the cleanup recorded on the team, as GET /teams would hand them to a client. */
function recorded(mongoUri: string, teamId: string): string[] {
  const script = `
    import { MongoClient, ObjectId } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    const team = await client.db('nuphos_e2e').collection('teams')
      .findOne({ _id: new ObjectId(process.argv[2]) })
    console.log(JSON.stringify((team?.freeBoxesDeleted ?? []).map((box) => box.deviceId)))
    await client.close()`

  return JSON.parse(
    execFileSync('bun', ['-e', script, mongoUri, teamId], {
      cwd: BACKEND_DIR,
      encoding: 'utf8',
      timeout: 10_000,
    }),
  ) as string[]
}

/** Makes the stack's signed-in user a member of `teamId`, which GET /teams can only list with an owner and a creation time. */
function join(mongoUri: string, fromTeam: string, teamId: string) {
  const script = `
    import { MongoClient, ObjectId } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    const teams = client.db('nuphos_e2e').collection('teams')
    const { members, ownerID, createdAt } = await teams.findOne({ _id: new ObjectId(process.argv[2]) })
    await teams.updateOne({ _id: new ObjectId(process.argv[3]) }, { $set: { members, ownerID, createdAt } })
    await client.close()`

  execFileSync('bun', ['-e', script, mongoUri, fromTeam, teamId], {
    cwd: BACKEND_DIR,
    timeout: 10_000,
  })
}

/** The device ids a member sees on a team over GET /teams. */
async function listed(stack: Stack, teamId: string): Promise<string[]> {
  const response = await fetch(`${stack.apiUrl}/teams`, {
    headers: { authorization: `Bearer ${stack.token}` },
  })

  must(response.ok, `GET /teams to answer, got ${String(response.status)}`)
  const { teams } = (await response.json()) as {
    teams: { id: string; freeBoxesDeleted?: { deviceId: string }[] }[]
  }
  const team = teams.find(({ id }) => id === teamId)

  must(team !== undefined, 'the member to see the team in GET /teams')

  return (team.freeBoxesDeleted ?? []).map(({ deviceId }) => deviceId)
}

/** Ends the team's start, as the resume finishing does. */
function release(mongoUri: string, teamId: string) {
  const script = `
    import { MongoClient, ObjectId } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    await client.db('nuphos_e2e').collection('teams')
      .updateOne({ _id: new ObjectId(process.argv[2]) }, { $unset: { boxStartLease: '' } })
    await client.close()`

  execFileSync('bun', ['-e', script, mongoUri, teamId], { cwd: BACKEND_DIR, timeout: 10_000 })
}

try {
  console.log(`Artifacts: ${artifacts}`)
  const stack = await startStack({
    boxes: true,
    freeBox: true,
    backendStub: {
      preload: resolve(import.meta.dirname, 'cli-release-stub.ts'),
      env: { COMPUTER_FREE_DELETE_AFTER_DAYS: '7' },
    },
  })

  // One Box per team: the unused one goes; the rest are kept for the reason each is named after.
  const team = () => randomBytes(12).toString('hex')
  const unusedTeam = team()
  const unused = freeBox(stack.mongoUri, unusedTeam, 8, [[8, 0]])
  const ranRecently = freeBox(stack.mongoUri, team(), 8, [
    [3, 2],
    [2.9, 0],
  ])
  const young = freeBox(stack.mongoUri, team(), 2, [])
  const onPlan = freeBox(stack.mongoUri, team(), 8, [[8, 0]], { plan: true })
  const running = freeBox(stack.mongoUri, team(), 8, [[8, 0]], { running: true })
  // Its team was deleted, so nothing can resume it.
  const orphan = freeBox(stack.mongoUri, team(), 8, [[8, 0]], { teamDoc: false })
  // Older, so the sweep reaches it first; its team is resuming a Box the sweep read as unused.
  const resumingTeam = team()
  const resuming = freeBox(stack.mongoUri, resumingTeam, 9, [[9, 0]], { leased: true })

  join(stack.mongoUri, stack.teamId, unusedTeam)
  join(stack.mongoUri, stack.teamId, resumingTeam)

  // The sweep runs each minute; without Redis every replica's claim succeeds. The stub first
  // refuses kills, as instabox does with an expired key (#3733).
  instaboxKill.refuse = true
  await until(
    'the sweep to fail to kill the unused Box',
    async () =>
      backendLog().some(
        (line) => line.includes('agent.box.free_delete_failed') && line.includes(unused),
      ),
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

  // A delete after the kill waits out the stub's silence on a gone machine, up to a minute.
  instaboxKill.refuse = false
  // The row goes before the event is logged, so wait for both.
  await until(
    'the unused free Box to be deleted',
    async () =>
      !remaining(stack.mongoUri, [unused, orphan]).length &&
      backendLog().filter((line) => line.includes('agent.box.free_deleted')).length >= 2,
    6 * 60_000,
  )
  must(
    remaining(stack.mongoUri, [ranRecently, young, onPlan, running, resuming]).length === 5,
    'the Boxes that ran 3 days ago, were made 2 days ago, are on a plan, are running, or whose team is starting one to be kept',
  )
  const deleted = backendLog().filter((line) => line.includes('agent.box.free_deleted'))

  console.log(deleted.join('\n'))
  must(
    deleted.length === 2 &&
      [unused, orphan].every((id) => deleted.some((line) => line.includes(id))),
    'one free_deleted event each, for the unused Box and the one without a team',
  )
  must(
    ![...instaboxMachines.values()].some((machine) => machine.metadata?.deviceId === unused),
    'the machine of the unused Box to be gone',
  )

  // The team keeps which Box went, so a Task on it can say why it is gone (#6269).
  await until(
    'the team to record the deleted Box',
    async () => recorded(stack.mongoUri, unusedTeam).includes(unused),
    60_000,
  )
  must(
    recorded(stack.mongoUri, resumingTeam).length === 0,
    'the team whose Box is kept to record nothing',
  )
  // What a Desktop reads: a member of each team over HTTP.
  must(
    (await listed(stack, unusedTeam)).includes(unused),
    'GET /teams to list the deleted Box for a member of the unused team',
  )
  must(
    (await listed(stack, resumingTeam)).length === 0,
    'GET /teams to list no deleted Box for a member of the kept team',
  )

  release(stack.mongoUri, resumingTeam)
  await until(
    'the Box of the team no longer starting one to be deleted',
    async () =>
      !remaining(stack.mongoUri, [resuming]).length &&
      backendLog().some(
        (line) => line.includes('agent.box.free_deleted') && line.includes(resuming),
      ),
    6 * 60_000,
  )
  console.log(
    'PASS an unused free Box is deleted once its machine is killed and its team is not starting one; one that ran is kept',
  )
} catch (error) {
  failed = true
  console.error(error)
  console.error(
    backendLog()
      .filter((line) => /agent\.box\.(free_|kill_failed)/.test(line))
      .join('\n'),
  )
  console.error(`FAIL: logs are in ${artifacts}`)
} finally {
  await stopAll()
}
process.exit(failed ? 1 : 0)
