// #8697: being added to a conversation reaches a phone once, as Desktop announces it, and does
// not hold back the post that follows.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { artifacts, until } from './processes.ts'

type Api = <T = unknown>(method: string, path: string, body?: object) => Promise<T>
type Push = {
  request: {
    collapseId?: string
    payload: { accountId?: string; aps?: { alert?: { title?: string; body?: string } } }
  }
}

export async function invitePushes(run: {
  teamId: string
  ownerId: string
  api: Api
  teammate: { id: string; api: Api }
  forSession: (id: string) => Push[]
}) {
  const { teamId, api, teammate, forSession } = run
  const me = await api<{ name?: string; email: string }>('GET', '/auth/me')
  const name = me.name || me.email

  await teammate.api('PUT', '/push/devices', {
    token: 'cd'.repeat(32),
    deviceId: 'e2e-teammate-phone',
    platform: 'ios',
    environment: 'sandbox',
  })
  const chat = async (title?: string) => {
    const { sessionId } = await api<{ sessionId: string }>('POST', '/agent/channels', {
      teamId,
      ...(title ? { title } : {}),
    })

    return sessionId
  }
  const invite = (sessionId: string) =>
    api('POST', `/agent/conversations/${sessionId}/participants`, {
      teamId,
      userIds: [teammate.id],
    })
  const pushed = (sessionId: string) =>
    forSession(sessionId)
      .filter(({ request }) => request.payload.accountId === teammate.id)
      .map(({ request }) => request.payload.aps?.alert)
  const named = await chat('E2E invites')
  const unnamed = await chat()

  await invite(named)
  await invite(unnamed)
  await until('both invites', async () => pushed(named).length > 0 && pushed(unnamed).length > 0)
  // Already in it: nothing more.
  await invite(named)
  await api('POST', `/agent/conversations/${named}/channel-messages`, {
    teamId,
    text: 'Welcome',
    mentions: [teammate.id],
  })
  await until('the mention after the invite', async () => pushed(named).length > 1)
  // Time for a push that should not come.
  await Bun.sleep(3_000)
  const received = {
    named: pushed(named),
    unnamed: pushed(unnamed),
    inviter: forSession(named).filter(({ request }) => request.payload.accountId === run.ownerId)
      .length,
  }

  writeFileSync(join(artifacts, 'invite-push.json'), JSON.stringify(received, null, 2))
  console.log(JSON.stringify(received, null, 2))
  assert.deepEqual(received, {
    named: [
      { title: 'E2E invites', body: `${name} invited you to E2E invites` },
      { title: `${name} mentioned you in E2E invites`, body: 'Welcome' },
    ],
    unnamed: [{ title: name, body: `${name} invited you to ${name}` }],
    inviter: 0,
  })
}
