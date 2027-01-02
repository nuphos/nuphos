// transfer-push.sh and transfer-pull.sh when a request is never answered, by file storage or by the
// backend, and when a download is slow but still moving. Real backend, MongoDB and store.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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
const SCRIPTS = join(BACKEND_DIR, 'src/lib/agent/builtin-skills/skills/file-transfer/scripts')
// Long enough for every bounded attempt, and far short of a connection that waits forever.
const LIMIT_MS = 50_000
// A slow download outlasts the scripts' 30 s without data, so a limit on its total time fails it.
const SLOW_SECONDS = 36

/** Forwards to `target`. The next request matching `silence` is accepted and never answered; the
 *  answer to the next one matching `slow` arrives in pieces over SLOW_SECONDS. Each happens once. */
function startProxy(port: number, target: number) {
  const proxy: { silence?: RegExp; slow?: RegExp } = {}

  createServer((incoming) => {
    const upstream = connect(target, '127.0.0.1')

    incoming.on('error', () => upstream.destroy())
    upstream.on('error', () => incoming.destroy())
    incoming.on('close', () => upstream.destroy())
    upstream.on('close', () => incoming.destroy())
    upstream.pipe(incoming)
    incoming.on('data', (chunk) => {
      const text = chunk.toString('latin1')

      if (proxy.silence?.test(text)) {
        proxy.silence = undefined
        incoming.removeAllListeners('data')
        incoming.resume()
        // Silent, not closed: the far end letting go must not reach the caller. Without the unpipe,
        // dropping a connection that is still opening ends `incoming` as well.
        upstream.unpipe(incoming)
        upstream.removeAllListeners('close')
        upstream.destroy()

        return
      }
      if (proxy.slow?.test(text)) {
        proxy.slow = undefined
        upstream.unpipe(incoming)
        upstream.removeAllListeners('close')
        void (async () => {
          const answer = Buffer.concat(await Array.fromAsync(upstream))
          const piece = Math.ceil(answer.length / SLOW_SECONDS)

          for (let at = 0; at < answer.length && !incoming.destroyed; at += piece) {
            incoming.write(answer.subarray(at, at + piece))
            await Bun.sleep(1000)
          }
          incoming.destroy()
        })()
        // The store closes after answering, so the whole answer is known to have arrived.
        upstream.write(text.replace('\r\n\r\n', '\r\nConnection: close\r\n\r\n'), 'latin1')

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
  const [mongoPort, backendPort, storagePort, storageProxyPort, publicProxyPort, ...apiPorts] =
    await freePorts(8)
  const mongoUri = startMongo(mongoPort!)
  const apiUrl = `http://127.0.0.1:${String(backendPort)}`
  const storage = await startStorage(storagePort!)
  // The backend's own requests to the store, and the presigned ones the scripts make.
  const store = startProxy(storageProxyPort!, storagePort!)
  const publicStore = startProxy(publicProxyPort!, storagePort!)
  /** A backend address that leaves the first request matching `silence` unanswered. */
  const backendSilentOn = (silence: RegExp) => {
    const port = apiPorts.pop()!

    startProxy(port, backendPort!).silence = silence

    return `http://127.0.0.1:${String(port)}`
  }

  await until('MongoDB to become primary', async () => initiateReplicaSet(mongoUri))
  spawn('backend', ['bun', 'run', 'src/index.ts'], {
    cwd: BACKEND_DIR,
    env: {
      ...backendEnv(backendPort!, apiUrl, mongoUri),
      ...storage,
      NUPHOS_FILE_TRANSFER_S3_PUBLIC_ENDPOINT: `http://127.0.0.1:${String(publicProxyPort)}`,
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
  const content = 'test'.repeat(10_000)
  const run = async (name: string, url: string, script: string, args: string[]) => {
    const started = Date.now()
    const child = Bun.spawn(['bash', join(SCRIPTS, script), teamId, ...args], {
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
    const ms = Date.now() - started

    console.log(`${name}: exit ${String(code)} in ${String(ms)} ms\n${stdout}${stderr}`)

    return { code, stdout, ms }
  }
  const push = async (name: string, url = apiUrl) => {
    const file = join(folder, `${name}.xlsx`)

    writeFileSync(file, content)
    const { code, stdout, ms } = await run(name, url, 'transfer-push.sh', [file])
    const groupId = /group (\S+) is ready /u.exec(stdout)?.[1]

    return { code, ms, groupId, ok: code === 0 && groupId !== undefined }
  }
  const healthy = await push('healthy')

  must(healthy.ok, 'a push to succeed while nothing stalls')
  const pull = async (name: string, url = apiUrl) => {
    const into = join(folder, name)
    const { code, ms } = await run(name, url, 'transfer-pull.sh', [healthy.groupId!, into])

    return {
      ms,
      ok: code === 0 && readFileSync(join(into, 'healthy.xlsx'), 'utf8') === content,
    }
  }
  const check = (label: string, ok: boolean) => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`)
    if (!ok) failed = true
  }

  // Side by side. Runs that share a proxy start once the one before has met its silence.
  store.silence = /^HEAD /u
  const headPush = push('silent-head')

  await until('a silent HEAD', async () => store.silence === undefined)
  publicStore.silence = /^PUT /u
  const putPush = push('silent-upload')

  await until('a silent upload', async () => publicStore.silence === undefined)
  publicStore.silence = /^GET /u
  const getPull = pull('silent-download')

  await until('a silent download', async () => publicStore.silence === undefined)
  publicStore.slow = /^GET /u
  const slowPull = pull('slow-download')

  await until('a slow download', async () => publicStore.slow === undefined)
  const [finalizePush, createPush, listPull] = await Promise.all([
    push('silent-finalize', backendSilentOn(/^POST \S+\/finalize /u)),
    push('silent-create', backendSilentOn(/^POST \S+\/file-transfers /u)),
    pull('silent-list', backendSilentOn(/^GET \S+\/download /u)),
  ])

  check('a push is delivered when storage leaves one request unanswered', (await headPush).ok)
  check('a push is delivered when one finalize goes unanswered', finalizePush.ok)
  check('a push is delivered when one upload goes unanswered', (await putPush).ok)
  check('a pull is delivered when one file list goes unanswered', listPull.ok)
  check('a pull is delivered when one download goes unanswered', (await getPull).ok)
  check('a push ends with an error when its create goes unanswered', createPush.code === 28)
  const slow = await slowPull

  check('a slow download that keeps moving is delivered', slow.ok && slow.ms > 31_000)
} catch (error) {
  failed = true
  console.error(error)
} finally {
  await stopAll()
}
process.exit(failed ? 1 : 0)
