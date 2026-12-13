// What the shots run against: a MongoDB and the backend on loopback, as the e2e stack starts
// them (scripts/e2e/stack.ts), without its agents and fakes. Nothing reaches the internet.
import { resolve } from 'node:path'

import { assertLoopbackOnly, backendEnv } from '../e2e/backend-env.ts'
import { freePorts, signInCode, spawn, until } from '../e2e/processes.ts'
import { initiateReplicaSet, startMongo } from '../e2e/stack.ts'

const BACKEND_DIR = resolve(import.meta.dirname, '../../apps/backend')
// The newest CLI release is fixed: GitHub rate-limits its unauthenticated lookup.
const RELEASE_STUB = resolve(import.meta.dirname, '../e2e/cli-release-stub.ts')

export type ShotsStack = { apiUrl: string; mongoUri: string; signInCode: typeof signInCode }

export async function startShotsStack(): Promise<ShotsStack> {
  const [mongoPort, backendPort] = await freePorts(2)
  const mongoUri = startMongo(mongoPort)

  await until('MongoDB to become primary', async () => initiateReplicaSet(mongoUri))
  const apiUrl = `http://127.0.0.1:${String(backendPort)}`

  // `backend` is the log signInCode reads.
  spawn('backend', ['bun', 'run', '--preload', RELEASE_STUB, 'src/index.ts'], {
    cwd: BACKEND_DIR,
    env: backendEnv(backendPort, apiUrl, mongoUri),
  })
  await until('the backend to be ready', async () => (await fetch(`${apiUrl}/health/ready`)).ok)
  await assertLoopbackOnly(backendPort)

  return { apiUrl, mongoUri, signInCode }
}
