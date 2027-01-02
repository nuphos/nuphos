// transfer-push.sh when a connection goes silent while it finalizes: file storage stops answering
// the backend, or the backend's answer never reaches the computer. Real backend, MongoDB and store.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { backendEnv } from './backend-env.ts'
import { client, must } from './binding-access-scenarios.ts'
import { artifacts, freePorts, signInCode, spawn, stopAll, until } from './processes.ts'
import { initiateReplicaSet, startMongo } from './stack.ts'
import { startStorage } from './storage.ts'

const { MongoClient } = (await import(
  resolve(import.meta.dirname, '../../apps/backend/node_modules/mongodb')
)) as typeof import('mongodb')
const BACKEND_DIR = resolve(import.meta.dirname, '../../apps/backend')
const SKILL = 'src/lib/agent/builtin-skills/skills/file-transfer/scripts/transfer-push.sh'
// Long enough for every bounded attempt, and far short of a connection that waits forever.
const LIMIT_MS = 50_000

/** Forwards to `target`. While `stalls` is positive, a connection whose first bytes match is
 *  accepted and never answered, and counts one down. */
function startProxy(port: number, target: number, match: RegExp) {
  const proxy = { stalls: 0, stalled: 0 }

  createServer((incoming) => {
    const upstream = connect(target, '127.0.0.1')

    incoming.on('error', () => upstream.destroy())
    upstream.on('error', () => incoming.destroy())
    incoming.on('close', () => upstream.destroy())
    upstream.on('close', () => incoming.destroy())
    upstream.pipe(incoming)
    incoming.on('data', (chunk) => {
      if (proxy.stalls > 0 && match.test(chunk.toString('latin1'))) {
        proxy.stalls -= 1
        proxy.stalled += 1
        incoming.removeAllListeners('data')
        incoming.resume()
        // Silent, not closed: the far end letting go must not reach the caller.
        upstream.removeAllListeners('close')
        upstream.destroy()

        return
      }
      upstream.write(chunk)
    })
  }).listen(port, '127.0.0.1')

  return proxy
}

let failed = false

try {
  console.log(`Artifacts: ${artifacts}`)
  const [mongoPort, backendPort, storagePort, storageProxyPort, apiProxyPort] = await freePorts(5)
  const mongoUri = startMongo(mongoPort!)
  const apiUrl = `http://127.0.0.1:${String(backendPort)}`
  const storage = await startStorage(storagePort!)
  const store = startProxy(storageProxyPort!, storagePort!, /^HEAD /u)
  const api = startProxy(apiProxyPort!, backendPort!, /^POST \S+\/finalize /u)

  await until('MongoDB to become primary', async () => initiateReplicaSet(mongoUri))
  spawn('backend', ['bun', 'run', 'src/index.ts'], {
    cwd: BACKEND_DIR,
    env: {
      ...backendEnv(backendPort!, apiUrl, mongoUri),
      ...storage,
      // Only the backend's own requests go through the proxy; the upload goes straight to the store.
      NUPHOS_FILE_TRANSFER_S3_PUBLIC_ENDPOINT: storage.NUPHOS_FILE_TRANSFER_S3_ENDPOINT!,
      NUPHOS_FILE_TRANSFER_S3_ENDPOINT: `http://127.0.0.1:${String(storageProxyPort)}`,
    },
  })
  await until('the backend to be ready', async () => (await fetch(`${apiUrl}/health/ready`)).ok)

  const email = `e2e-${String(Date.now())}@example.com`
  const anonymous = client(apiUrl, '')

  await anonymous('POST', '/auth/email/request-code', { email })
  await until('the sign-in code', async () => signInCode(email))
  const signedIn = await anonymous('POST', '/auth/email/verify-code', {
    email,
    code: signInCode(email),
  })
  const { token } = signedIn.body as { token: string }
  const call = client(apiUrl, token)
  const teamId = ((await call('POST', '/teams', { name: 'E2E' })).body as { team: { id: string } })
    .team.id
  const userId = ((await call('GET', '/auth/me')).body as { id: string }).id
  const mongo = await new MongoClient(mongoUri).connect()
  const sessionId = randomUUID()

  await mongo.db('nuphos_e2e').collection('agent_conversations').insertOne({
    sessionId,
    teamId,
    userId,
    title: 'Transfer',
    firstMessage: 'hi',
    messageCount: 0,
    createdAt: new Date(),
    lastActiveAt: new Date(),
  })
  await mongo.close()
  const folder = mkdtempSync(join(tmpdir(), 'e2e-transfer-'))
  const push = async (name: string, url: string) => {
    const file = join(folder, `${name}.xlsx`)

    writeFileSync(file, 'test')
    const started = Date.now()
    const child = Bun.spawn(['bash', join(BACKEND_DIR, SKILL), teamId, file], {
      env: {
        PATH: process.env.PATH ?? '',
        NUPHOS_BACKEND_URL: url,
        NUPHOS_TOKEN: token,
        NUPHOS_SESSION_ID: sessionId,
      },
      stdout: 'pipe',
      stderr: 'pipe',
      // Its own process group: stopping bash alone leaves the curl it waits for.
      detached: true,
    })
    const limit = setTimeout(() => process.kill(-child.pid, 'SIGKILL'), LIMIT_MS)
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])

    clearTimeout(limit)

    console.log(
      `${name}: exit ${String(code)} in ${String(Date.now() - started)} ms\n${stdout}${stderr}`,
    )

    return { code, stdout }
  }
  const delivered = ({ code, stdout }: { code: number; stdout: string }) =>
    code === 0 && / is ready /u.test(stdout)
  const check = (label: string, ok: boolean) => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`)
    if (!ok) failed = true
  }

  const viaProxy = `http://127.0.0.1:${String(apiProxyPort)}`

  must(delivered(await push('healthy', viaProxy)), 'a push to succeed while nothing stalls')
  store.stalls = 1
  api.stalls = 1
  // Side by side: the second starts once the first has met the silent store.
  const storagePending = push('storage', apiUrl)

  await until('storage to leave a request unanswered', async () => store.stalled === 1)
  const [storagePush, backendPush] = await Promise.all([storagePending, push('backend', viaProxy)])

  must(api.stalled === 1, 'one finalize request to have been left unanswered')
  check('a push is delivered when storage leaves one request unanswered', delivered(storagePush))
  check('a push is delivered when one finalize goes unanswered', delivered(backendPush))
} catch (error) {
  failed = true
  console.error(error)
} finally {
  await stopAll()
}
process.exit(failed ? 1 : 0)
