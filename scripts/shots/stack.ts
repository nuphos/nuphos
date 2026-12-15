// What the shots run against: a MongoDB and the backend on loopback, as the e2e stack starts
// them (scripts/e2e/stack.ts), without its agents and fakes. Nothing reaches the internet.
import { generateKeyPairSync } from 'node:crypto'
import { resolve } from 'node:path'

import { assertLoopbackOnly, backendEnv } from '../e2e/backend-env.ts'
import { startInstaboxStub } from '../e2e/instabox-stub.ts'
import { freePorts, signInCode, spawn, until } from '../e2e/processes.ts'
import { startSlackStub } from '../e2e/slack-stub.ts'
import { initiateReplicaSet, startMongo } from '../e2e/stack.ts'

const BACKEND_DIR = resolve(import.meta.dirname, '../../apps/backend')
// The newest CLI release is fixed: GitHub rate-limits its unauthenticated lookup.
const RELEASE_STUB = resolve(import.meta.dirname, '../e2e/cli-release-stub.ts')

export type ShotsStack = { apiUrl: string; mongoUri: string; signInCode: typeof signInCode }

export async function startShotsStack(): Promise<ShotsStack> {
  const [mongoPort, backendPort] = await freePorts(2)
  const mongoUri = startMongo(mongoPort)
  // The scene's Boxes and Slack workspace exist only in this process's stand-ins for them.
  const instabox = await startInstaboxStub()
  const slack = await startSlackStub()

  await until('MongoDB to become primary', async () => initiateReplicaSet(mongoUri))
  const apiUrl = `http://127.0.0.1:${String(backendPort)}`

  // `backend` is the log signInCode reads. The scene is dated weeks before the run, which
  // the hourly sweep would read as idle and archive. A public URL lets admins rent a computer from Nuphos.
  spawn('backend', ['bun', 'run', '--preload', RELEASE_STUB, 'src/index.ts'], {
    cwd: BACKEND_DIR,
    env: {
      ...backendEnv(backendPort, apiUrl, mongoUri),
      ...instabox,
      ...slack,
      NUPHOS_PUBLIC_BACKEND_URL: apiUrl,
      COMPUTER_DEFAULT_VCPU_LIMIT: '8',
      AGENT_AUTO_ARCHIVE_IDLE_DAYS: '0',
      ...socialSignIn(),
    },
  })
  await until('the backend to be ready', async () => (await fetch(`${apiUrl}/health/ready`)).ok)
  await assertLoopbackOnly(backendPort)

  return { apiUrl, mongoUri, signInCode }
}

/** Made-up Google and Apple sign-in settings, so the sign-in screen offers both, as nuphos.ai's
 *  does. Nothing signs in with them: listing a provider reaches neither. Apple's key only has to
 *  be a real P-256 one, as the backend signs with it to check the settings. */
function socialSignIn() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })

  return {
    GOOGLE_OAUTH_CLIENT_ID: 'docs-shots.apps.example.com',
    GOOGLE_OAUTH_CLIENT_SECRET: 'docs-shots-not-a-real-secret',
    APPLE_OAUTH_CLIENT_ID: 'com.example.docs-shots',
    APPLE_OAUTH_TEAM_ID: 'DOCSSHOTS1',
    APPLE_OAUTH_KEY_ID: 'DOCSSHOTS1',
    APPLE_OAUTH_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  }
}
