// Members of the stack's team, signed in with email codes, and the API as each of them.
import { until } from './processes.ts'

import type { Stack } from './stack.ts'

export type Member = { email: string; token: string; id: string }

/** The fields the scenarios read from the backend's answers. */
type Answer = {
  token?: string
  id?: string
  invitation?: { id: string }
  members?: { id: string; email: string }[]
}

export function api(stack: Stack, token: string) {
  return async (method: string, path: string, body?: unknown) => {
    const response = await fetch(stack.apiUrl + path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await response.text()

    return { status: response.status, body: text ? (JSON.parse(text) as Answer) : ({} as Answer) }
  }
}

/** Signs a new person in with an email code and has the team's owner invite them in. */
export async function joinTeam(stack: Stack, name: string): Promise<Member> {
  const email = `e2e-${name}-${String(Date.now())}@example.com`
  const anonymous = api(stack, '')

  await anonymous('POST', '/auth/email/request-code', { email })
  await until(`${name}'s sign-in code to be logged`, async () => stack.signInCode(email))
  const signedIn = await anonymous('POST', '/auth/email/verify-code', {
    email,
    code: stack.signInCode(email),
  })
  const token = String(signedIn.body.token)
  const owner = api(stack, stack.token)
  const invited = await owner('POST', `/teams/${stack.teamId}/invitations`, {
    inviteeEmail: email,
  })
  const accepted = await api(stack, token)(
    'POST',
    `/invitations/${String(invited.body.invitation?.id)}/accept`,
  )

  if (accepted.status >= 300) throw new Error(`${name} could not join: ${accepted.status}`)
  const members = await owner('GET', `/teams/${stack.teamId}/members`)
  const id = (members.body.members ?? []).find((member) => member.email === email)?.id

  if (!id) throw new Error(`${name} is not listed as a member`)

  return { email, token, id }
}

/** A member's user id, as `token` sees the team. */
export async function memberId(stack: Stack, token: string, teamId: string, email: string) {
  const members = await api(stack, token)('GET', `/teams/${teamId}/members`)
  const id = (members.body.members ?? []).find((member) => member.email === email)?.id

  if (!id) throw new Error(`${email} is not listed as a member`)

  return id
}
