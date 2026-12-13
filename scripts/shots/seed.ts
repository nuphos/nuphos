// The made-up team every shot shows. Only example.com addresses and invented names: a shot
// must never carry a real account.
import { until } from '../e2e/processes.ts'

import type { ShotsStack } from './stack.ts'

type Person = { email: string; name: string; username: string }

export const scene = {
  team: 'Acme Studio',
  owner: { email: 'ada@example.com', name: 'Ada Park', username: 'ada' },
  members: [
    { email: 'ben@example.com', name: 'Ben Ortiz', username: 'ben', role: 'EDITOR' },
    { email: 'chen@example.com', name: 'Chen Wei', username: 'chen', role: 'VIEWER' },
  ],
} as const

export type Seeded = { teamId: string; ownerToken: string }

async function call<T>(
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
async function signIn(stack: ShotsStack, person: Person): Promise<string> {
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

export async function seed(stack: ShotsStack): Promise<Seeded> {
  const ownerToken = await signIn(stack, scene.owner)
  const { team } = await call<{ team: { id: string } }>(stack, 'POST', '/teams', ownerToken, {
    name: scene.team,
  })

  for (const member of scene.members) {
    const token = await signIn(stack, member)
    const { invitation } = await call<{ invitation: { id: string } }>(
      stack,
      'POST',
      `/teams/${team.id}/invitations`,
      ownerToken,
      { inviteeEmail: member.email, role: member.role },
    )

    await call(stack, 'POST', `/invitations/${invitation.id}/accept`, token)
  }

  return { teamId: team.id, ownerToken }
}
