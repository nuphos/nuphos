// Who signed a computer's agents in, against a real MongoDB: it outlives forgetting the
// computer, a late check ends only the sign-in it checked, its owner's own CLI sign-in
// replaces it, and a member leaving the team ends only what went out of someone's reach.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb, db } from '@/lib/db'

import {
  endAgentSignIn,
  endSignInsOnLeave,
  forgetOwnSignIn,
  recordAgentSignIn,
} from './agent-sign-ins'
import { dropFromTeamGrants, transferTeamComputers } from './device-grants'
import { revokeTeamMemberAccess } from './local-share-revoke'
import { dropOwnerTeamGrants } from './owner-grants'
import {
  agentDevices,
  deleteAgentDevice,
  findGrantedDevices,
  getAgentDevice,
  listAgentDevicesForUser,
  listDevicesGrantedInTeam,
  upsertAgentDevice,
} from './store'

const OWNER = new ObjectId().toHexString()
const TEAM = new ObjectId().toHexString()
const at = new Date('2026-11-13T00:00:00Z')
const registration = {
  label: 'Mac',
  platform: 'darwin',
  allowLocalExec: true,
}
const noReset = () => Promise.resolve({ state: 'done' as const })

describe.skipIf(!process.env.TEST_MONGODB_URI)('who signed a computer’s agents in', () => {
  beforeAll(async () => {
    await connectDb()
  })

  afterAll(async () => {
    await agentDevices().deleteMany({ userId: OWNER })
    await db().collection('agent_devices_forgotten').deleteMany({ userId: OWNER })
    await closeDb()
  })

  test('forgetting a computer keeps its ended sign-ins and pending resets until it registers again', async () => {
    const deviceId = new ObjectId().toHexString()
    const ref = { userId: OWNER, deviceId }
    const reset = { id: 'r1', agent: { instanceId: 'i1' }, actorId: 'lead', teamId: TEAM, at }

    await upsertAgentDevice(OWNER, { ...registration, deviceId })
    await agentDevices().updateOne(ref, {
      $set: {
        access: [{ teamId: TEAM, everyone: true, userIds: [], managerIds: [] }],
        signIns: [{ agent: 'claude-code', userId: 'lead', teamId: TEAM, at, endedAt: at }],
        pendingResets: [reset],
      },
    })

    expect(await deleteAgentDevice(OWNER, deviceId)).toBe(true)
    // Forgotten: nothing finds or lists it.
    expect(await getAgentDevice(OWNER, deviceId)).toBeNull()
    expect(await listAgentDevicesForUser(OWNER)).toEqual([])
    expect(await listDevicesGrantedInTeam(TEAM)).toEqual([])
    expect(await findGrantedDevices(TEAM, deviceId)).toEqual([])
    expect(await agentDevices().countDocuments(ref)).toBe(0)

    await upsertAgentDevice(OWNER, { ...registration, deviceId })
    const back = await getAgentDevice(OWNER, deviceId)

    expect(back?.signIns).toEqual([
      { agent: 'claude-code', userId: 'lead', teamId: TEAM, at, endedAt: at },
    ])
    expect(back?.pendingResets).toEqual([reset])
    // It did not come back with its grants.
    expect(back?.access).toBeUndefined()
    // Forgotten again with nothing to keep, it registers again with nothing.
    await agentDevices().updateOne(ref, { $unset: { signIns: '', pendingResets: '' } })
    await deleteAgentDevice(OWNER, deviceId)
    await upsertAgentDevice(OWNER, { ...registration, deviceId })
    expect((await getAgentDevice(OWNER, deviceId))?.signIns).toBeUndefined()
  })

  test('a late check ends only the sign-in it checked, not a newer one from another team', async () => {
    const deviceId = new ObjectId().toHexString()
    const ref = { userId: OWNER, deviceId }
    const agent = { provider: 'claude-code' as const }
    const checked = { userId: 'lead', teamId: TEAM, at }
    const newer = { userId: 'lead', teamId: 'other-team', at: new Date(at.getTime() + 1000) }

    await upsertAgentDevice(OWNER, { ...registration, deviceId })
    expect(await recordAgentSignIn(ref, agent, checked)).toBe(true)
    expect(await recordAgentSignIn(ref, agent, newer)).toBe(true)
    // The check of the first sign-in finishes only now, after the second was recorded.
    await endAgentSignIn(ref, agent, checked, noReset)

    expect((await getAgentDevice(OWNER, deviceId))?.signIns).toEqual([
      { agent: 'claude-code', ...newer },
    ])
  })

  test('its owner signing its default agent in with the CLI here replaces the earlier signer', async () => {
    const deviceId = new ObjectId().toHexString()
    const ref = { userId: OWNER, deviceId }
    const manager = { userId: 'manager', teamId: TEAM, at }

    await upsertAgentDevice(OWNER, { ...registration, deviceId })
    await recordAgentSignIn(ref, { provider: 'claude-code' }, manager)
    await recordAgentSignIn(ref, { provider: 'codex' }, manager)

    expect(await forgetOwnSignIn(OWNER, deviceId, 'claude-code')).toBe(true)
    expect((await getAgentDevice(OWNER, deviceId))?.signIns).toEqual([
      { agent: 'codex', ...manager },
    ])
    // A Box's agents are not its owner's CLI login.
    await agentDevices().updateOne(ref, { $set: { box: { provider: 'instabox', teamId: TEAM } } })
    expect(await forgetOwnSignIn(OWNER, deviceId, 'codex')).toBe(false)
    expect(await forgetOwnSignIn('someone-else', deviceId, 'codex')).toBe(false)
  })

  test('a member leaving signs out their own accounts, not other people’s', async () => {
    const [bob, alice] = [new ObjectId().toHexString(), new ObjectId().toHexString()]
    const team = new ObjectId().toHexString()
    const box = { provider: 'instabox' as const, teamId: team }
    const computer = async (
      owner: string,
      signedInBy: Record<string, string>,
      grant: { everyone?: boolean; userIds?: string[] } | null,
      cloud?: typeof box,
    ) => {
      const deviceId = new ObjectId().toHexString()

      await upsertAgentDevice(owner, { ...registration, deviceId })
      await agentDevices().updateOne(
        { userId: owner, deviceId },
        {
          $set: {
            signIns: Object.entries(signedInBy).map(([agent, userId]) => ({
              agent,
              userId,
              teamId: team,
              at,
            })),
            ...(grant
              ? {
                  access: [
                    { teamId: team, everyone: false, userIds: [], managerIds: [], ...grant },
                  ],
                }
              : {}),
            ...(cloud ? { box: { ...cloud, createdBy: owner } } : {}),
          },
        },
      )

      return { userId: owner, deviceId }
    }
    const otherTeam = new ObjectId().toHexString()
    const twoTeams = await computer(OWNER, { t1: bob }, { everyone: true })

    // Shared with everyone in both teams, with one account signed in from each.
    await agentDevices().updateOne(twoTeams, {
      $push: {
        access: { teamId: otherTeam, everyone: true, userIds: [], managerIds: [] },
        signIns: { agent: 't2', userId: bob, teamId: otherTeam, at },
      },
    })
    const computers = {
      twoTeams,
      sharedBox: await computer(
        OWNER,
        { codex: alice, 'claude-code': bob },
        { everyone: true },
        box,
      ),
      namedMac: await computer(OWNER, { a1: alice, b1: bob }, { userIds: [alice, bob] }),
      bobsMac: await computer(bob, { a2: alice, b2: bob }, { everyone: true }),
      bobsBox: await computer(bob, { grok: bob }, null, box),
    }

    await revokeTeamMemberAccess(
      team,
      bob,
      { actorUserId: OWNER, via: 'team_removal' },
      {
        revokeTeamBoxStreams: () => Promise.resolve(),
        listGranted: listDevicesGrantedInTeam,
        revokeStreams: () => Promise.resolve(),
        dropFromGrants: dropFromTeamGrants,
        dropOwnerGrants: dropOwnerTeamGrants,
        transferComputers: transferTeamComputers,
        endSignIns: endSignInsOnLeave,
        teamOwner: () => Promise.resolve(OWNER),
        dropTrusts: () => Promise.resolve(),
        memberIds: () => Promise.resolve([OWNER, alice]),
      },
    )
    // None of these computers is online, so each reset asked for waits on its record.
    await Bun.sleep(500)

    const state = async (ref: { userId: string; deviceId: string }) => {
      const device = await agentDevices().findOne(ref)

      return {
        ended: (device?.signIns ?? []).filter((s) => s.endedAt).map((s) => s.agent),
        queued: (device?.pendingResets ?? [])
          .map((r) => ('instanceId' in r.agent ? r.agent.instanceId : r.agent.provider))
          .sort((a, b) => a.localeCompare(b)),
      }
    }
    const after = Object.fromEntries(
      await Promise.all(
        Object.entries(computers).map(async ([name, ref]) => [name, await state(ref)] as const),
      ),
    )

    await agentDevices().deleteMany({ userId: bob })
    expect(after).toEqual({
      // They still use it through the other team, so the account signed in from there stays.
      twoTeams: { ended: ['t1'], queued: ['t1'] },
      sharedBox: { ended: ['claude-code'], queued: ['claude-code'] },
      namedMac: { ended: ['b1'], queued: ['b1'] },
      // Their computer stays theirs; a teammate's account on it went out of that teammate's reach.
      bobsMac: { ended: ['a2'], queued: ['a2'] },
      // A cloud computer of the team passes on to its owner, without their account.
      bobsBox: { ended: ['grok'], queued: ['grok'] },
    })
  })
})
