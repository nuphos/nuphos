// `bun scripts/e2e/run-departed-computer.ts`: a team administrator and the computers other members
// joined, on a real backend and MongoDB. All data is fictional.
import { backendEnv } from './backend-env.ts'
import { boxRow } from './box-scenarios.ts'
import { artifacts, freePorts, signInCode, spawn, stopAll, until } from './processes.ts'
import { initiateReplicaSet, startMongo } from './stack.ts'

type Json = Record<string, any>

const [mongoPort, backendPort] = await freePorts(2)
const mongoUri = startMongo(mongoPort!)
const apiUrl = `http://127.0.0.1:${String(backendPort)}`
let failed = false

const call = async (token: string, method: string, path: string, body?: unknown) => {
  const response = await fetch(apiUrl + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

  return { status: response.status, body: (await response.json().catch(() => ({}))) as Json }
}
const ok = async (token: string, method: string, path: string, body?: unknown) => {
  const result = await call(token, method, path, body)

  if (result.status >= 400)
    throw new Error(
      `${method} ${path} answered ${String(result.status)} ${JSON.stringify(result.body)}`,
    )

  return result.body
}
const check = (label: string, pass: boolean) => {
  console.log(`${pass ? 'PASS' : 'FAIL'} ${label}`)
  if (!pass) failed = true
}

async function signIn(email: string): Promise<{ token: string; id: string }> {
  const post = async (path: string, body: unknown) =>
    (await (
      await fetch(apiUrl + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    ).json()) as Json

  await post('/auth/email/request-code', { email })
  await until('the sign-in code', async () => signInCode(email))
  const verified = await post('/auth/email/verify-code', { email, code: signInCode(email) })

  return { token: verified.token as string, id: (verified.user?.id ?? verified.userId) as string }
}

try {
  console.log(`Artifacts: ${artifacts}`)
  await until('MongoDB to become primary', async () => initiateReplicaSet(mongoUri))
  spawn('backend', ['bun', 'run', 'src/index.ts'], {
    cwd: new URL('../../apps/backend', import.meta.url).pathname,
    env: backendEnv(backendPort!, apiUrl, mongoUri),
  })
  await until('the backend', async () => (await fetch(`${apiUrl}/health/ready`)).ok)

  const stamp = String(Date.now())
  const admin = await signIn(`admin-${stamp}@example.com`)
  const team = (await ok(admin.token, 'POST', '/teams', { name: 'Departures' })).team.id as string
  const member = await signIn(`member-${stamp}@example.com`)
  const invited = (
    await ok(admin.token, 'POST', `/teams/${team}/invitations`, {
      inviteeEmail: `member-${stamp}@example.com`,
      role: 'EDITOR',
    })
  ).invitation

  await ok(member.token, 'POST', `/invitations/${String(invited.id)}/accept`)

  // The member joins two computers; one is shared with the whole team, one is not.
  const join = async (label: string) => {
    const { token } = await ok(member.token, 'POST', '/agent/devices/join-tokens', { label })
    const joined = await ok(member.token, 'POST', '/auth/devices/join', {
      token,
      label,
      platform: 'linux',
    })

    return { id: String(joined.deviceId), credential: String(joined.credential) }
  }
  const shared = await join('Shared server')

  await join('Private server')

  await ok(member.token, 'PUT', `/agent/devices/${shared.id}/share?teamId=${team}`, {
    level: 'full',
    everyone: true,
    userIds: [],
  })

  // A Box the member created, shared with nobody.
  boxRow(mongoUri, {
    userId: member.id,
    deviceId: 'e2e-member-box',
    label: 'Member Box',
    platform: 'linux',
    allowLocalExec: true,
    box: { provider: 'instabox', sandboxId: 'm_e2e', teamId: team, createdBy: member.id },
    access: [{ teamId: team, everyone: false, userIds: [], managerIds: [] }],
  })

  const computers = async (token: string) =>
    call(token, 'GET', `/teams/${team}/computers`).then((result) => ({
      status: result.status,
      list: ((result.body.computers ?? []) as Json[]).map((device) => String(device.label)),
      boxes: ((result.body.computers ?? []) as Json[])
        .filter((device) => device.box)
        .map((device) => String(device.label)),
    }))

  check(
    'a member who is not an administrator cannot list computers',
    (await computers(member.token)).status === 403,
  )
  check(
    'administrator sees the computer shared with the team',
    (await computers(admin.token)).list.includes('Shared server'),
  )
  check(
    'a computer shared with no one is not on the team’s list',
    !(await computers(admin.token)).list.includes('Private server'),
  )

  check(
    'administrator sees a Box shared with nobody, and only it as a Box',
    (await computers(admin.token)).boxes.join() === 'Member Box',
  )
  check(
    'seeing it there does not let the administrator use it',
    !JSON.stringify(await ok(admin.token, 'GET', `/agent/devices?teamId=${team}`)).includes(
      'e2e-member-box',
    ),
  )

  await ok(admin.token, 'DELETE', `/teams/${team}/members/${member.id}`)
  const after = await computers(admin.token)

  console.log('administrator sees after removal:', after.list)
  check(
    'the departed member’s computer is still listed for the administrator',
    after.list.includes('Shared server'),
  )
  check(
    'a stranger cannot remove it',
    (await call(member.token, 'DELETE', `/teams/${team}/computers/${member.id}/${shared.id}`))
      .status === 403,
  )
  check(
    'the administrator removes the departed member’s computer',
    (await call(admin.token, 'DELETE', `/teams/${team}/computers/${member.id}/${shared.id}`))
      .status === 200,
  )
  check('it leaves the list', !(await computers(admin.token)).list.includes('Shared server'))
  check(
    'removing it again answers 404',
    (await call(admin.token, 'DELETE', `/teams/${team}/computers/${member.id}/${shared.id}`))
      .status === 404,
  )
} catch (error) {
  console.error(error)
  failed = true
} finally {
  await stopAll()
}
process.exit(failed ? 1 : 0)
