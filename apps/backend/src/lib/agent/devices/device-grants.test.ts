import { expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'

type Call = { op: string; filter: unknown; update?: unknown; options?: unknown }

const calls: Call[] = []
const audits: Record<string, unknown>[] = []
// What the next update matches, and whether the computer is still there.
const db = { matched: 1, exists: true }
// When set, what each guarded update finds in turn, as the leave flow's loop sees it.
let queue: Record<string, unknown>[] | null = null
const stored = {
  _id: 'device-1',
  userId: 'owner',
  deviceId: 'mac',
  access: [{ teamId: 'team', everyone: false, userIds: ['old'], managerIds: ['lead'] }],
}
const collection = {
  findOneAndUpdate: (filter: unknown, update: unknown, options: unknown) => {
    calls.push({ op: 'findOneAndUpdate', filter, update, options })
    if (queue) return Promise.resolve(queue.shift() ?? null)

    return Promise.resolve(db.matched ? stored : null)
  },
  insertOne: (doc: Record<string, unknown>) => {
    audits.push(doc)

    return Promise.resolve({ acknowledged: true })
  },
  findOne: () => Promise.resolve(db.exists ? { deviceId: 'mac' } : null),
  updateMany: (filter: unknown, update: unknown, options?: unknown) => {
    calls.push({ op: 'updateMany', filter, update, ...(options ? { options } : {}) })

    return Promise.resolve({ matchedCount: 1 })
  },
}

useDb({ db: () => ({ collection: () => collection }) })

const { addTeamUse, dropFromTeamGrants, setTeamUse, teamGrant, teamUse, transferTeamComputers } =
  await import('./device-grants')

const { dropOwnerTeamGrants, removeTeamGrant } = await import('./owner-grants')

const by = { actorUserId: 'owner', via: 'share' as const }

test('replacing a team’s use list is one update that keeps former managers still named (#7535)', async () => {
  calls.length = 0

  expect(await setTeamUse('owner', 'mac', 'team', { everyone: false, userIds: ['mate'] }, by)).toBe(
    true,
  )
  expect(calls).toHaveLength(1)
  const update = calls[0]?.update as { $set: { access: { $concatArrays: unknown[] } } }[]

  // A pipeline update: the other teams' grants, then this one, in a single write.
  expect(Array.isArray(update)).toBe(true)
  const [others, mine] = update[0]?.$set.access.$concatArrays ?? []

  expect(others).toEqual({
    $filter: { input: { $ifNull: ['$access', []] }, cond: { $ne: ['$$this.teamId', 'team'] } },
  })
  expect((mine as Record<string, unknown>[])[0]?.userIds).toEqual({ $literal: ['mate'] })
  // Released apps show those a release before #7535 let manage it as managing it: kept while named.
  expect((mine as Record<string, unknown>[])[0]?.managerIds).toMatchObject({
    $let: {
      in: { $filter: { cond: { $in: ['$$id', { $literal: ['mate'] }] } } },
    },
  })
  // Nothing guards the write: only the owner saves, and no list follows from a read.
  expect(calls[0]?.filter).toEqual({ userId: 'owner', deviceId: 'mac' })
  // The fields an older release reads get the same list, so a rollback still sees it.
  expect(Object.keys(update[0]?.$set ?? {})).toEqual(['access', 'box', 'shares', 'updatedAt'])
  expect(JSON.stringify(update[0]?.$set)).toContain(
    '{"teamId":"team","level":"full","everyone":false,"userIds":["mate"]}',
  )
})

test('managers given are kept only while they are named', async () => {
  calls.length = 0
  const use = { everyone: false, userIds: ['mate'] }

  expect(await setTeamUse('owner', 'mac', 'team', use, by, ['mate', 'gone'])).toBe(true)
  const update = calls[0]?.update as { $set: { access: { $concatArrays: unknown[] } } }[]
  const [, mine] = update[0]?.$set.access.$concatArrays ?? []

  expect((mine as Record<string, unknown>[])[0]?.managerIds).toEqual({ $literal: ['mate'] })
})

test('adding use keeps who already uses it, former managers too, and leaves everyone alone', async () => {
  calls.length = 0
  const device = {
    userId: 'owner',
    deviceId: 'mac',
    access: [{ teamId: 'team', everyone: false, userIds: ['mate'], managerIds: ['lead'] }],
  } as never

  expect(await addTeamUse(device, 'team', ['mate', 'new'], by)).toBe(true)
  const update = calls[0]?.update as { $set: { access: { $concatArrays: unknown[] } } }[]
  const [, mine] = update[0]?.$set.access.$concatArrays ?? []

  expect((mine as Record<string, unknown>[])[0]?.userIds).toEqual({
    $literal: ['mate', 'lead', 'new'],
  })
  calls.length = 0
  const everyone = {
    userId: 'owner',
    deviceId: 'mac',
    access: [{ teamId: 'team', everyone: true, userIds: [], managerIds: [] }],
  } as never

  expect(await addTeamUse(everyone, 'team', ['new'], by)).toBe(true)
  expect(calls).toHaveLength(0)
})

test('every change is audited with who made it, their authority and the grant it replaced', async () => {
  audits.length = 0
  await setTeamUse('owner', 'mac', 'team', { everyone: false, userIds: ['mate'] }, by)

  expect(calls.at(-1)?.options).toEqual({ returnDocument: 'before' })
  expect(audits).toEqual([
    {
      ownerUserId: 'owner',
      deviceId: 'mac',
      teamId: 'team',
      actorUserId: 'owner',
      actorAuthority: 'owner',
      via: 'share',
      previous: { everyone: false, userIds: ['old'], managerIds: ['lead'] },
      next: { everyone: false, userIds: ['mate'], managerIds: [] },
      changedAt: expect.any(Date),
    },
  ])
  // Nothing written, nothing audited.
  db.matched = 0
  db.exists = false
  expect(await setTeamUse('owner', 'mac', 'team', { everyone: true, userIds: [] }, by)).toBe(false)
  expect(audits).toHaveLength(1)
  db.matched = 1
  db.exists = true
})

test('teamGrant reads only the asked team', () => {
  const grant = { teamId: 'a', everyone: true, userIds: [], managerIds: [] }
  const device = { access: [grant] } as unknown as Parameters<typeof teamGrant>[0]

  expect(teamGrant(device, 'a')).toBe(grant)
  expect(teamGrant(device, 'b')).toBeUndefined()
})

test('those a grant once let manage the computer are among those who use it', () => {
  const device = {
    access: [
      { teamId: 'a', everyone: false, userIds: ['mate', 'lead'], managerIds: ['lead', 'x'] },
    ],
  } as unknown as Parameters<typeof teamUse>[0]

  expect(teamUse(device, 'a')).toEqual({ everyone: false, userIds: ['mate', 'lead', 'x'] })
  expect(teamUse(device, 'b')).toEqual({ everyone: false, userIds: [] })
})

test('leaving a team drops the person from its grants and their own grants, one audited computer at a time', async () => {
  calls.length = 0
  audits.length = 0
  const leave = { actorUserId: 'admin', via: 'team_removal' as const }
  const theirs = {
    _id: 'device-3',
    userId: 'mate',
    deviceId: 'pc',
    access: [{ teamId: 'team', everyone: true, userIds: [], managerIds: [] }],
  }

  queue = [stored, { ...stored, _id: 'device-2', deviceId: 'mini' }]
  await dropFromTeamGrants('team', 'lead', leave)
  queue = [theirs]
  await dropOwnerTeamGrants('team', 'mate', leave)
  queue = null

  // Each loop runs until nothing matches: two computers, then the miss that ends it.
  expect(calls.map((call) => call.op)).toEqual(Array(5).fill('findOneAndUpdate'))
  expect(calls[0]).toEqual({
    op: 'findOneAndUpdate',
    filter: {
      access: {
        $elemMatch: { teamId: 'team', $or: [{ userIds: 'lead' }, { managerIds: 'lead' }] },
      },
    },
    update: { $pull: { 'access.$[grant].userIds': 'lead', 'access.$[grant].managerIds': 'lead' } },
    options: { returnDocument: 'before', arrayFilters: [{ 'grant.teamId': 'team' }] },
  })
  expect(calls[3]).toEqual({
    op: 'findOneAndUpdate',
    filter: {
      userId: 'mate',
      box: { $exists: false },
      access: {
        $elemMatch: {
          teamId: 'team',
          $or: [{ everyone: true }, { userIds: { $ne: [] } }, { managerIds: { $ne: [] } }],
        },
      },
    },
    update: {
      $set: {
        'access.$[grant].everyone': false,
        'access.$[grant].userIds': [],
        'access.$[grant].managerIds': [],
      },
    },
    options: { returnDocument: 'before', arrayFilters: [{ 'grant.teamId': 'team' }] },
  })
  expect(audits.map((audit) => audit.deviceId)).toEqual(['mac', 'mini', 'pc'])
  expect(audits[0]).toMatchObject({
    actorUserId: 'admin',
    actorAuthority: 'team_membership',
    via: 'team_removal',
    previous: { everyone: false, userIds: ['old'], managerIds: ['lead'] },
    next: { everyone: false, userIds: ['old'], managerIds: [] },
  })
  // Their own computer stays on the team's list with no one granted, so an administrator can remove it.
  expect(audits[2]).toMatchObject({
    previous: { everyone: true, userIds: [], managerIds: [] },
    next: { everyone: false, userIds: [], managerIds: [] },
  })
})

test('a computer the update leaves matching ends the loop instead of spinning', async () => {
  calls.length = 0
  audits.length = 0
  // As if a later change broke the update: it finds the same computer again and again.
  queue = [stored, stored, stored]
  await dropFromTeamGrants('team', 'lead', { actorUserId: 'lead', via: 'team_leave' })
  queue = null

  expect(calls).toHaveLength(2)
  expect(audits).toHaveLength(1)
})

test('a person leaving hands the team’s cloud computers they own to its owner, audited', async () => {
  calls.length = 0
  audits.length = 0
  queue = [{ ...stored, box: { teamId: 'team', createdBy: 'owner' } }]
  await transferTeamComputers('team', 'owner', 'boss', { actorUserId: 'owner', via: 'team_leave' })
  queue = null

  expect(calls[0]?.filter).toEqual({
    'box.teamId': 'team',
    'box.createdBy': 'owner',
    'box.provider': { $ne: 'k8s' },
  })
  expect(calls[0]?.update).toMatchObject({ $set: { 'box.createdBy': 'boss' } })
  const grant = { everyone: false, userIds: ['old'], managerIds: ['lead'] }

  expect(audits).toEqual([
    expect.objectContaining({
      deviceId: 'mac',
      teamId: 'team',
      via: 'team_leave',
      actorAuthority: 'team_membership',
      previous: grant,
      next: grant,
      owner: { from: 'owner', to: 'boss' },
    }),
  ])
})

test('an administrator removing a computer from a team pulls its grant, audited as theirs', async () => {
  calls.length = 0
  audits.length = 0
  queue = [stored, null as never]
  db.exists = true

  await removeTeamGrant('team', 'owner', 'mac', { actorUserId: 'admin', via: 'admin_remove' })
  expect(calls[0]?.update).toEqual({ $pull: { access: { teamId: 'team' } } })
  expect(audits[0]).toMatchObject({
    actorUserId: 'admin',
    actorAuthority: 'team_admin',
    via: 'admin_remove',
    next: null,
  })

  queue = null
})
