// The stack under test: a real MongoDB, file store, backend and OpenAB, with a deterministic
// ACP agent in place of a model and fakes for what it calls out to. Nothing reaches the internet.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { assertLoopbackOnly, backendEnv } from './backend-env.ts'
import { startDiscordStub } from './discord-stub.ts'
import { startEntitlementsStub } from './entitlements-stub.ts'
import { startInstaboxStub } from './instabox-stub.ts'
import {
  artifacts,
  freePorts,
  frozen,
  logPath,
  signInCode,
  spawn,
  stop,
  until,
} from './processes.ts'
import { rollBackend, startRedis } from './replicas.ts'
import {
  agentOnline,
  fixtureBundle,
  signedInAgent,
  startSecondComputer,
} from './second-computer.ts'
import { shortSweeps } from './short-sweeps.ts'
import { startSlackStub } from './slack-stub.ts'
import { startStorage } from './storage.ts'
import { startWebhookReceiver } from './webhook-receiver.ts'
import { startWhatsAppStub } from './whatsapp-stub.ts'

const BACKEND_DIR = resolve(import.meta.dirname, '../../apps/backend')
const MONGO_IMAGE = 'mongo:8.0.32'

export type Stack = {
  apiUrl: string
  /** For what only the database can set up, such as a row that is gone. */
  mongoUri: string
  email: string
  token: string
  teamId: string
  /** One JSON line per turn the fixture agent started or finished. */
  acpLog: string
  signInCode: typeof signInCode
  /** The computers the fixture agents run on, to tell them from the app's own. */
  agentDeviceIds: () => string[]
  /** Keeps the agent from opening new sessions, as a slow start does, until the returned function is called. */
  holdSessionOpening: () => () => void
  /** The first agent offers Claude Code's "Default" stand-in until the returned function is called; its computer reads its models when it starts, so each restarts it. */
  offerDefaultStandIn: () => Promise<() => Promise<void>>
  /** Stops OpenAB and its agents, runs `whileDown`, then starts it again on the same address, as a runtime restart does, offering the runtime `jobs` given. */
  restartAgentHost: (whileDown?: () => Promise<void>, jobs?: string) => Promise<void>
  /** Freezes OpenAB and its agents, so its sockets stay open and nothing answers, runs `whileFrozen`, then lets them go on. */
  freezeAgentHost: (whileFrozen: () => Promise<void>) => Promise<void>
  /** Stops the backend and starts it again on the same address and database, as a deploy does,
   *  with `env` added to it and any backend started after it. */
  restartBackend: (env?: Record<string, string>) => Promise<void>
  /** A rolling deploy: a new replica on its own address is ready, then the old one is sent SIGTERM and drains. Needs `redis`. */
  rollBackend: () => Promise<{ apiUrl: string; log: string; exited: Promise<void> }>
  /** Freezes the backend, so every request waits, runs `whileFrozen`, then lets it go on. */
  freezeBackend: (whileFrozen: () => Promise<void>) => Promise<void>
  backendEnv: Record<string, string> // The backend's environment, for a replica; needs `redis`.
  cloudflareState: () => string // State of the newest Cloudflare authorization.
  cloudflareShare: () => unknown
}

/** E2E_MONGODB_URI, else a mongod on this computer (MONGOD names it), else the compose stack's image. */
export function startMongo(freePort: number): string {
  if (process.env.E2E_MONGODB_URI) return process.env.E2E_MONGODB_URI
  const port = String(freePort)
  const mongod = process.env.MONGOD ?? 'mongod'

  if (spawnSync(mongod, ['--version'], { stdio: 'ignore' }).status === 0) {
    const dbpath = join(artifacts, 'mongo')

    mkdirSync(dbpath, { recursive: true })
    const listen = ['--bind_ip', '127.0.0.1', '--port', port]

    spawn('mongo', [mongod, ...listen, '--dbpath', dbpath, '--replSet', 'rs0'])
  } else {
    // Kernel 6.19+: let glibc own rseq, as deploy/compose does (SERVER-121912).
    const run = ['docker', 'run', '--rm', '-e', 'GLIBC_TUNABLES=glibc.pthread.rseq=1']
    // The same port inside and out, so the replica set's one member is the address we dial.
    const publish = ['-p', `127.0.0.1:${port}:${port}`]

    spawn('mongo', [...run, ...publish, MONGO_IMAGE, '--replSet', 'rs0', '--port', port])
  }

  return `mongodb://127.0.0.1:${port}/?directConnection=true`
}

/** The backend needs transactions, so a lone mongod becomes a one-member replica set. */
export function initiateReplicaSet(uri: string): boolean {
  const script = `
    import { MongoClient } from 'mongodb'
    const client = await new MongoClient(process.argv[1], { serverSelectionTimeoutMS: 1000 }).connect()
    const admin = client.db('admin')
    const host = new URL(process.argv[1]).host
    await admin.command({ replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host }] } }).catch(() => {})
    const { ismaster } = await admin.command({ hello: 1 }).then((r) => ({ ismaster: r.isWritablePrimary }))
    await client.close()
    process.exit(ismaster ? 0 : 1)`

  try {
    execFileSync('bun', ['-e', script, uri], { cwd: BACKEND_DIR, stdio: 'ignore', timeout: 10_000 })

    return true
  } catch {
    return false
  }
}

function cloudflarePending(uri: string): { _id?: string; share?: unknown } {
  const script = `
    import { MongoClient } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    const [pending] = await client.db('nuphos_e2e').collection('cloudflare_oauth_pending')
      .find().sort({ expiresAt: -1 }).limit(1).toArray()
    await client.close()
    console.log(JSON.stringify(pending ?? {}))`

  return JSON.parse(
    execFileSync('bun', ['-e', script, uri], { cwd: BACKEND_DIR, timeout: 10_000 }).toString(),
  ) as { _id?: string; share?: unknown }
}

export async function startStack(
  options: {
    botOnboarding?: boolean
    boxes?: boolean
    freeBox?: boolean
    /** Builds uploaded-avatar URLs on `apiUrl`, as Desktop expects; offers Boxes too (#7453). */
    publicOrigin?: boolean
    redis?: boolean
    /** A module the backend loads first, with the environment it reads. */
    backendStub?: { preload: string; env: Record<string, string> }
  } = {},
): Promise<Stack> {
  const [mongoPort, backendPort, storagePort] = await freePorts(3)
  const mongoUri = startMongo(mongoPort)
  const fakes = {
    ...(options.redis ? await startRedis() : {}),
    ...(await startStorage(storagePort)),
    ...(await startInstaboxStub()),
    ...(await startSlackStub()),
    ...(await startDiscordStub()),
    ...(await startWhatsAppStub()),
    ...(await startWebhookReceiver()),
    ...(await startEntitlementsStub()),
  }

  await until('MongoDB to become primary', async () => initiateReplicaSet(mongoUri))
  const apiUrl = `http://127.0.0.1:${String(backendPort)}`
  const acpLog = join(artifacts, 'acp.jsonl')
  const holdOpening = join(artifacts, 'hold-opening')
  const standIn = join(artifacts, 'stand-in')
  // A file the fixture agent checks for, until the returned function removes it.
  const flag = (path: string) => () => {
    writeFileSync(path, '')

    return () => rmSync(path)
  }

  writeFileSync(acpLog, '')
  // The newest CLI release is fixed: GitHub rate-limits its unauthenticated lookup.
  const stub = resolve(import.meta.dirname, 'cli-release-stub.ts')
  const sweeps = shortSweeps(logPath('backend'))
  let restartEnv: Record<string, string> = {}
  const startBackend = (name = 'backend', port = backendPort, url = apiUrl) =>
    spawn(name, ['bun', 'run', '--preload', options.backendStub?.preload ?? stub, 'src/index.ts'], {
      cwd: BACKEND_DIR,
      env: {
        ...backendEnv(port, url, mongoUri, options),
        ...(options.boxes ? { NUPHOS_PUBLIC_BACKEND_URL: apiUrl } : {}),
        ...(options.freeBox
          ? { COMPUTER_DEFAULT_MONTHLY_HOURS: '50', COMPUTER_DEFAULT_VCPU_LIMIT: '2' }
          : {}),
        ...fakes,
        ...sweeps.started(name, { ...options.backendStub?.env, ...restartEnv }),
      },
    })
  const backendReady = async () => {
    await until('the backend to be ready', async () => (await fetch(`${apiUrl}/health/ready`)).ok)
    await until('both sweep timers to be shortened', sweeps.shortened)
  }
  const backends = [startBackend()]

  await backendReady()
  await assertLoopbackOnly(backendPort)

  const email = `e2e-${String(Date.now())}@example.com`
  let token = ''
  const post = async (path: string, body: unknown) => {
    const response = await fetch(apiUrl + path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token && { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    })

    if (!response.ok) {
      throw new Error(`${path} answered ${String(response.status)}: ${await response.text()}`)
    }

    return (await response.json()) as { token: string; team: { id: string } }
  }

  await post('/auth/email/request-code', { email })
  await until('the sign-in code to be logged', async () => signInCode(email))
  token = (await post('/auth/email/verify-code', { email, code: signInCode(email) })).token
  const teamId = (await post('/teams', { name: 'E2E' })).team.id

  const stack: Stack = {
    apiUrl,
    mongoUri,
    email,
    token,
    teamId,
    acpLog,
    signInCode,
    agentDeviceIds: () => computers.map((computer) => computer.deviceId),
    holdSessionOpening: flag(holdOpening),
    offerDefaultStandIn: async () => {
      const stop = flag(standIn)()

      await stack.restartAgentHost()

      return async () => {
        stop()
        await stack.restartAgentHost()
      }
    },
    restartAgentHost: async (whileDown, jobs = '') => {
      await computers[0].stop()
      await whileDown?.()
      await computers[0].start(jobs ? { OPENAB_RUNTIME_JOBS: jobs } : {})
      await agentOnline(stack, token, computers[0].deviceId)
    },
    freezeAgentHost: (whileFrozen) => computers[0].freeze(whileFrozen),
    restartBackend: async (env = {}) => {
      restartEnv = env
      await stop(backends.at(-1)!)
      backends.push(startBackend())
      await backendReady()
    },
    rollBackend: async () => rollBackend(backends, startBackend),
    freezeBackend: (whileFrozen) => frozen(backends.at(-1)!, whileFrozen),
    backendEnv: { ...backendEnv(backendPort, apiUrl, mongoUri, options), ...fakes },
    cloudflareState: () => cloudflarePending(mongoUri)._id ?? '',
    cloudflareShare: () => cloudflarePending(mongoUri).share,
  }

  // The computers the fixture agents run on, as `nuphos agent` runs one, each signed in as the
  // owner: the first agent, the one a Task moves to or delegates to, and one that is Codex.
  const me = (await (
    await fetch(`${apiUrl}/auth/me`, { headers: { authorization: `Bearer ${token}` } })
  ).json()) as { user?: { id: string }; id?: string }
  const ownerId = me.user?.id ?? me.id ?? ''
  const release = join(artifacts, 'release')
  const computers: Awaited<ReturnType<typeof startSecondComputer>>[] = []

  for (const [label, name, provider] of [
    ['E2E fixture agent', 'first', 'claude-code'],
    ['E2E second agent', 'second', 'claude-code'],
    ['E2E Codex agent', 'codex', 'codex'],
  ] as const) {
    const computer = await startSecondComputer(stack, label, {
      runtimeDir: fixtureBundle(stack, name, release, {
        provider,
        env: {
          ...(options.botOnboarding ? { E2E_BOT_ONBOARDING: 'true' } : {}),
          E2E_HOLD_OPENING: holdOpening,
          E2E_STAND_IN: standIn,
        },
      }),
      ...signedInAgent(ownerId, provider),
    })

    // Every teammate runs on it, as on a runtime the team shared.
    const share = await fetch(
      `${apiUrl}/agent/devices/${computer.deviceId}/share?teamId=${teamId}`,
      {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ level: 'full', everyone: true, userIds: [] }),
      },
    )

    if (!share.ok) throw new Error(`Sharing ${label} answered ${String(share.status)}`)
    await agentOnline(stack, token, computer.deviceId)
    computers.push(computer)
  }

  return stack
}
