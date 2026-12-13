// How the seed reaches the stack: the backend's REST API as a signed-in person, a fake
// computer's runtime tunnel, and the database for what no route writes.
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

import { until } from '../e2e/processes.ts'

import type { ShotsStack } from './stack.ts'

export type Person = { email: string; name: string; username: string }

export async function call<T>(
  stack: ShotsStack,
  method: string,
  path: string,
  token: string,
  body?: unknown,
) {
  const response = await fetch(stack.apiUrl + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  if (!response.ok) {
    throw new Error(
      `${method} ${path} answered ${String(response.status)}: ${await response.text()}`,
    )
  }

  return (await response.json()) as T
}

/** Signs `person` in with the code the backend logs, and names them. */
export async function signIn(stack: ShotsStack, person: Person): Promise<string> {
  await call(stack, 'POST', '/auth/email/request-code', '', { email: person.email })
  await until(`${person.email}'s sign-in code`, async () => stack.signInCode(person.email))
  const { token } = await call<{ token: string }>(stack, 'POST', '/auth/email/verify-code', '', {
    email: person.email,
    code: stack.signInCode(person.email),
  })

  await call(stack, 'PATCH', '/auth/me', token, {
    name: person.name,
    username: person.username,
    avatarURL: '',
  })

  return token
}

export type Computer = { deviceId: string; label: string; platform: string }
export type Runtime = { id: string; label: string; local?: { deviceId?: string } }

/** Runs `script` with the backend's MongoDB driver: `db` is the stack's database and `args`
 *  holds the JSON values passed in. For what no route writes, such as a past time. */
export function inDb(stack: ShotsStack, script: string, args: unknown) {
  const program = `
    import { MongoClient } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    const db = client.db('nuphos_e2e')
    const args = JSON.parse(process.argv[2])
    ${script}
    await client.close()`

  execFileSync('bun', ['-e', program, stack.mongoUri, JSON.stringify(args)], {
    cwd: resolve(import.meta.dirname, '../../apps/backend'),
    timeout: 20_000,
  })
}

/** A computer of the owner's, online with signed-in agents until the returned function runs. */
export async function connect(
  stack: ShotsStack,
  token: string,
  computer: Computer,
  agents: string[],
) {
  const authorization = `Bearer ${token}`

  await call(stack, 'PUT', '/agent/devices', token, { ...computer, allowLocalExec: true })
  const host = new WebSocket(
    `${stack.apiUrl.replace(/^http/, 'ws')}/agent/devices/${computer.deviceId}/runtime-tunnel`,
    { headers: { authorization } } as unknown as string[],
  )

  host.addEventListener('message', (event: MessageEvent) => {
    if (String(event.data).includes('"ping"')) host.send(JSON.stringify({ t: 'pong' }))
  })
  await new Promise((opened, failed) => {
    host.addEventListener('open', opened)
    host.addEventListener('error', failed)
  })
  const signedIn = { cli: { installed: true, loggedIn: true } }

  host.send(
    JSON.stringify({
      t: 'status',
      status: { agents: Object.fromEntries(agents.map((agent) => [agent, signedIn])) },
    }),
  )

  return () => host.close()
}

export async function runtimesOf(
  stack: ShotsStack,
  token: string,
  teamId: string,
  deviceId: string,
) {
  let found: Runtime[] = []

  await until(`the runtimes of ${deviceId}`, async () => {
    const { runtimes } = await call<{ runtimes: Runtime[] }>(
      stack,
      'GET',
      `/teams/${teamId}/agent-runtimes`,
      token,
    )

    found = runtimes.filter((runtime) => runtime.local?.deviceId === deviceId)

    return found.length > 0
  })

  return found
}

export const runtimeFor = (runtimes: Runtime[], name: RegExp) => {
  const runtime = runtimes.find((candidate) => name.test(candidate.label))

  if (!runtime) throw new Error(`No ${String(name)} runtime in ${JSON.stringify(runtimes)}`)

  return runtime
}
