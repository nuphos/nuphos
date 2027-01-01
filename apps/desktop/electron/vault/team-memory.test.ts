import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'

import { TEAM, backend, mockBackend, on, reset } from './team-backend.test-helper.ts'

mockBackend()
const vault = await import('./vault.ts')
const team = await import('./team.ts')
const change = await import('./team-changes.ts')
const memory = await import('./team-memory.ts')

beforeEach(async () => {
  reset()
  await on('mac', vault.enroll)
})

test('a read that finishes late leaves what a later one remembered', async () => {
  await change.teamRotate(TEAM)
  const before = await team.ownDevice()

  await change.teamRotate(TEAM)
  const keys = await team.teamKeys(TEAM)
  const { link } = await team.state(TEAM)

  await change.teamRotate(TEAM)
  const { teams } = await team.ownDevice()

  await memory.accept(TEAM, before, keys, link, undefined)
  assert.deepEqual((await team.ownDevice()).teams, teams)
  assert.equal(teams?.[TEAM]?.accepted?.version, 3)
})

test('only the device in this vault remembers anything', async () => {
  const change = () => ({ secret: 'AAAAAAA=' })

  await assert.rejects(memory.remember('another', TEAM, change), /no longer in your vault/)
  assert.equal((await team.ownDevice()).teams, undefined)
})

test('the next version leaves out the device it is made without, still listed or not', async () => {
  await change.teamRotate(TEAM)
  await on('cli', vault.enroll)
  await team.teamJoin(TEAM)
  const { thisRecipientId: cli, code } = await team.teamStatus(TEAM)

  await on('mac', vault.enroll)
  await change.teamApprove(TEAM, cli ?? '', code ?? '')
  await change.teamRotate(TEAM, (r) => r.id === cli)
  assert.equal(backend.versions.at(-1)?.wraps.length, 1)
  assert.equal(backend.recipients.find((r) => r.id === cli)?.state, 'pending')
})
