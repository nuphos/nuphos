// `bun scripts/e2e/run-free-box-reissue.ts`: a new account's free Box is deleted, as an unstarted
// one is (#6122); when an app lists the account's teams again, the free Box comes back, and
// listing them again does not make a second one (#6123).
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

import { backendLog } from './backend-log.ts'
import { client, must } from './binding-access-scenarios.ts'
import { instaboxMachines } from './instabox-stub.ts'
import { artifacts, stopAll, until } from './processes.ts'
import { startStack } from './stack.ts'

const BACKEND_DIR = resolve(import.meta.dirname, '../../apps/backend')
let failed = false

/** Runs `script` with the MongoDB driver against the stack's database; returns its output. */
function mongo(mongoUri: string, script: string, ...args: string[]): string {
  const body = `
    import { MongoClient } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    const devices = client.db('nuphos_e2e').collection('agent_devices')
    const args = process.argv.slice(2)
    ${script}
    await client.close()`

  return execFileSync('bun', ['-e', body, mongoUri, ...args], {
    cwd: BACKEND_DIR,
    encoding: 'utf8',
    timeout: 10_000,
  })
}

/** The device ids of the team's Boxes. */
function teamBoxes(mongoUri: string, teamId: string): string[] {
  return JSON.parse(
    mongo(
      mongoUri,
      `const rows = await devices.find({ 'box.teamId': args[0] }).toArray()
       console.log(JSON.stringify(rows.map((row) => row.deviceId)))`,
      teamId,
    ),
  ) as string[]
}

try {
  console.log(`Artifacts: ${artifacts}`)
  const stack = await startStack({ boxes: true, freeBox: true })
  const email = `e2e-free-box-reissue-${String(Date.now())}@example.com`
  const anonymous = client(stack.apiUrl, '')

  await anonymous('POST', '/auth/email/request-code', { email })
  await until('the sign-in code to be logged', async () => stack.signInCode(email))
  const verified = await anonymous('POST', '/auth/email/verify-code', {
    email,
    code: stack.signInCode(email),
  })
  const as = client(stack.apiUrl, (verified.body as { token: string }).token)
  const team = await as('POST', '/teams', { name: 'New user' })

  must(team.status < 300, `the workspace to be made, got ${team.text}`)
  const teamId = (team.body as { team: { id: string } }).team.id

  await until('the first free Box', async () => teamBoxes(stack.mongoUri, teamId).length === 1)
  const [first] = teamBoxes(stack.mongoUri, teamId)

  // Gone as the unstarted-Box sweep leaves it: no row and no machine.
  mongo(stack.mongoUri, 'await devices.deleteMany({ "box.teamId": args[0] })', teamId)
  for (const [id, machine] of instaboxMachines) {
    if (machine.metadata?.teamId === teamId) instaboxMachines.delete(id)
  }

  must((await as('GET', '/teams')).status === 200, 'the teams to be listed')
  await until(
    'the free Box to come back',
    async () => teamBoxes(stack.mongoUri, teamId).length === 1,
    60_000,
  )
  const [second] = teamBoxes(stack.mongoUri, teamId)

  must(second !== first, 'a new Box, not the deleted one')
  await as('GET', '/teams')
  await as('GET', '/teams')
  await new Promise((done) => setTimeout(done, 5_000))
  must(teamBoxes(stack.mongoUri, teamId).length === 1, 'listing again to make no second Box')
  const reissued = backendLog().filter((line) => line.includes('agent.box.free_reissued'))

  console.log(reissued.join('\n'))
  must(reissued.length === 1, 'one free_reissued event')
  console.log('PASS a user with no computer left gets the free Box again, once')
} catch (error) {
  failed = true
  console.error(error)
  console.error(`FAIL: logs are in ${artifacts}`)
} finally {
  await stopAll()
}
process.exit(failed ? 1 : 0)
