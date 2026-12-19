// A pull request opened with its session's sealed `Nuphos-Link` trailer is linked to that
// session (#6665), so failing CI wakes the agent that opened it. One from someone who cannot push,
// with a bare, replayed or foreign trailer, or from a fork, stays unlinked. Real backend, Redis queue and OpenAB runtime; GitHub is a stub.
import { createHmac, generateKeyPairSync, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'

import { sealTrailer } from '../../apps/backend/src/lib/agent/session-trailer.ts'

import { client, must } from './binding-access-scenarios.ts'
import { runGithubSetup, signConversationToken } from './pr-autobind-setup.ts'
import { artifacts, freePorts, stopAll, until } from './processes.ts'
import { startStack } from './stack.ts'

const { MongoClient, ObjectId } = (await import(
  resolve(import.meta.dirname, '../../apps/backend/node_modules/mongodb')
)) as typeof import('mongodb')
const SECRET = randomUUID()
const sha = 'e'.repeat(40)
let failed = false
const messages = new Map<string, string>()

const check = (label: string, ok: boolean) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`)
  if (!ok) failed = true
}

const [githubPort] = await freePorts(1)
const github = Bun.serve({
  port: githubPort,
  hostname: '127.0.0.1',
  fetch: (request) => {
    const path = new URL(request.url).pathname

    if (path === '/app/installations/77')
      return Response.json({
        id: 77,
        repository_selection: 'all',
        suspended_at: null,
        permissions: { contents: 'write', pull_requests: 'write' },
      })
    if (path.endsWith('/access_tokens'))
      return Response.json({ token: 'e2e-token', expires_at: '2099-01-01T00:00:00Z' })
    if (path.endsWith('/collaborators/pusher/permission'))
      return Response.json({ permission: 'write' })
    if (path.endsWith('/collaborators/stranger/permission'))
      return Response.json({ permission: 'read' })
    const commit = /\/commits\/([0-9a-f]{40})$/.exec(path)

    if (commit) return Response.json({ commit: { message: messages.get(commit[1] ?? '') ?? '' } })
    const pull = /^\/repos\/acme\/app\/pulls\/(\d+)$/.exec(path)

    if (pull)
      return Response.json({
        number: Number(pull[1]),
        title: 'A change',
        state: 'open',
        merged: false,
        head: { sha },
        base: { repo: { id: 34, full_name: 'acme/app' } },
      })
    if (path.endsWith('/check-runs'))
      return Response.json({
        check_runs: [{ id: 1, name: 'Backend', status: 'completed', conclusion: 'failure' }],
      })
    if (path.endsWith('/status'))
      return Response.json({ state: 'failure', total_count: 0, statuses: [] })
    if (path.endsWith('/reviews')) return Response.json([])

    return Response.json({ message: 'Not Found' }, { status: 404 })
  },
})

try {
  console.log(`Artifacts: ${artifacts}`)
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const stack = await startStack({
    redis: true,
    backendStub: {
      preload: resolve(import.meta.dirname, 'github-api-stub.ts'),
      env: {
        E2E_GITHUB_API: `http://127.0.0.1:${String(githubPort)}`,
        GITHUB_APP_ID: '1',
        GITHUB_APP_SLUG: 'nuphos-e2e',
        GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
        GITHUB_APP_WEBHOOK_SECRET: SECRET,
      },
    },
  })
  const as = client(stack.apiUrl, stack.token)
  const mongo = await new MongoClient(stack.mongoUri).connect()
  const db = mongo.db('nuphos_e2e')
  const id = randomUUID()
  const started = await as('POST', '/agent/chat', {
    id,
    teamId: stack.teamId,
    messages: [
      { id: randomUUID(), role: 'user', parts: [{ type: 'text', text: 'Hi E2E_DELIVERY:start' }] },
    ],
  })

  must(started.status === 200, `chat to start, got ${started.status}`)
  await db
    .collection<{ githubInstallations: Record<string, unknown>[] }>('team_byos_bindings')
    .updateOne(
      { _id: new ObjectId(stack.teamId) },
      {
        $push: {
          githubInstallations: {
            id: new ObjectId(),
            installationId: 77,
            accountLogin: 'acme',
            accountType: 'Organization',
            accountId: 1,
            targetType: 'all',
            createdAt: new Date(),
          },
        },
      },
      { upsert: true },
    )
  await db
    .collection('agent_conversations')
    .updateOne({ sessionId: id }, { $set: { 'credentialAccess.githubInstallationIds': ['77'] } })
  const send = async (event: string, payload: object) => {
    const body = JSON.stringify({
      installation: { id: 77 },
      repository: { id: 34, full_name: 'acme/app' },
      ...payload,
    })
    const signature = createHmac('sha256', SECRET).update(body).digest('hex')
    const response = await fetch(`${stack.apiUrl}/github-app/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': event,
        'X-GitHub-Delivery': randomUUID(),
        'X-Hub-Signature-256': `sha256=${signature}`,
      },
      body,
      signal: AbortSignal.timeout(60_000),
    })

    must(response.status === 204, `the webhook to be accepted, got ${response.status}`)
  }
  const signed = (session: string, branch: string) =>
    sealTrailer(SECRET, session, 'acme/app', branch)
  const opened = (number: number, login: string, branch: string, trailer: string, fork = false) => {
    const headSha = number.toString(16).padStart(40, '0')

    messages.set(headSha, `Change\n\n${trailer}`)

    return send('pull_request', {
      action: 'opened',
      sender: { type: 'User', login },
      pull_request: {
        number,
        head: { sha: headSha, ref: branch, repo: { full_name: fork ? 'fork/app' : 'acme/app' } },
      },
    })
  }
  const linked = async () =>
    (await db.collection('agent_resource_links').find({ sessionId: id }).toArray()).map(
      (row) => row.resource as { number: number },
    )
  const wakes = async () =>
    (await db.collection('agent_messages').find({ sessionId: id, role: 'user' }).toArray())
      .map((message) => JSON.stringify(message))
      .filter((message) => message.includes('GitHub CI finished'))

  // Everything that names the session without proof, or that cannot be trusted, links nothing.
  await opened(8, 'stranger', 'b8', signed(id, 'b8'))
  await opened(9, 'pusher', 'b9', `Nuphos-Link: ${id}`)
  await opened(10, 'pusher', 'b10', signed(id, 'another-branch'))
  await opened(11, 'pusher', 'b11', signed(randomUUID(), 'b11'))
  await opened(12, 'pusher', 'b12', signed(id, 'b12'), true)
  await Bun.sleep(5_000)
  check(
    'a stranger, a bare id, a replay, a foreign session and a fork link nothing',
    (await linked()).length === 0,
  )

  const me = await as('GET', '/auth/me')
  const meBody = me.body as { user?: { id?: string }; id?: string } | null
  const userId = meBody?.user?.id ?? meBody?.id ?? ''

  must(me.status === 200 && Boolean(userId), `current user id, got ${String(me.status)}`)
  const conversationToken = signConversationToken(userId, id, stack.teamId, stack.apiUrl)
  const setupOk = await runGithubSetup(stack.apiUrl, stack.teamId, conversationToken, [
    '77',
    '--for-commit',
    '--repo',
    'acme/app',
    '--branch',
    'fix-ci',
  ])
  const scriptTrailer = /^Nuphos-Link: [\w-]+$/mu.exec(setupOk.stdout)?.[0] ?? ''

  check(
    'setup-credentials.sh prints Co-authored-by and sealed Nuphos-Link from the real backend',
    setupOk.code === 0 &&
      setupOk.stderr === '' &&
      setupOk.stdout.includes('Co-authored-by:') &&
      scriptTrailer.startsWith('Nuphos-Link: ') &&
      !setupOk.stdout.includes(conversationToken) &&
      !setupOk.stdout.includes('e2e-token'),
  )
  const setupBad = await runGithubSetup(stack.apiUrl, stack.teamId, conversationToken, [
    '77',
    '--for-commit',
    '--repo',
    'badrepo',
    '--branch',
    'fix-ci',
  ])

  check(
    'setup-credentials.sh surfaces HTTP 400 invalid_request without JSONDecodeError or token leak',
    setupBad.code === 0 &&
      setupBad.stderr.includes('HTTP 400 invalid_request') &&
      !setupBad.stderr.includes('JSONDecodeError') &&
      !setupBad.stderr.includes(conversationToken) &&
      !setupBad.stderr.includes('e2e-token'),
  )

  await opened(7, 'pusher', 'fix-ci', scriptTrailer)
  await until('the PR to be linked', async () => (await linked()).length > 0)
  check(
    'a PR whose head commit has the sealed session trailer from setup-credentials.sh is linked',
    (await linked())[0]?.number === 7,
  )
  check('and it is the only one', (await linked()).length === 1)

  await send('check_suite', {
    action: 'completed',
    sender: { type: 'Bot', login: 'github-actions[bot]' },
    check_suite: {
      status: 'completed',
      conclusion: 'failure',
      head_sha: sha,
      pull_requests: [{ number: 7 }],
    },
  })
  await until('the session to be woken', async () => (await wakes()).length > 0)
  check(
    'failing CI on the linked PR wakes the session',
    (await wakes())[0]?.includes('failed') ?? false,
  )

  // Personal-credential / no-installation selection still receives a sealed session trailer.
  await db
    .collection('agent_conversations')
    .updateOne({ sessionId: id }, { $set: { 'credentialAccess.githubInstallationIds': [] } })
  const noInstallRes = await fetch(
    `${stack.apiUrl}/teams/${stack.teamId}/github-installations/session-trailer?repository=acme%2Fapp&branch=fix-personal`,
    { headers: { authorization: `Bearer ${conversationToken}` } },
  )
  const noInstallBody = (await noInstallRes.json()) as { trailer?: string | null }

  check(
    'session-trailer succeeds even when credentialAccess.githubInstallationIds is empty',
    noInstallRes.status === 200 &&
      typeof noInstallBody.trailer === 'string' &&
      noInstallBody.trailer.startsWith('Nuphos-Link: '),
  )
  await mongo.close()
} catch (error) {
  console.error(error)
  failed = true
} finally {
  await github.stop(true)
  await stopAll()
}
process.exit(failed ? 1 : 0)
