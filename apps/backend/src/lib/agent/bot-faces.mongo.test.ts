import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { Collection, ObjectId } from 'mongodb'

import { closeDb, connectDb, db } from '@/lib/db'
import { teams } from '@/lib/identity/shared'

import {
  faceSvg,
  faceUnavailable,
  pickableFaces,
  seedBotFaces,
  setTeamFaces,
  upsertFace,
} from './bot-faces'

const teamId = new ObjectId()
const other = new ObjectId()

describe.skipIf(!process.env.TEST_MONGODB_URI)('Bot faces as data', () => {
  beforeAll(async () => {
    await connectDb()
    await db().collection('botFaces').deleteMany({})
    await teams().insertMany([
      { _id: teamId, name: 'a' },
      { _id: other, name: 'b' },
    ] as never)
    await seedBotFaces()
  })
  afterAll(async () => {
    await teams().deleteMany({ _id: { $in: [teamId, other] } })
    await closeDb()
  })

  test('seeding again updates the picture of a built-in face and keeps who may pick it', async () => {
    const builtIn = await Bun.file(new URL('./bot-faces/05-rembrandt.svg', import.meta.url)).text()

    expect(await pickableFaces(teamId.toHexString())).toHaveLength(29)
    expect(await faceSvg('05-rembrandt')).toBe(builtIn)
    await upsertFace('05-rembrandt', {
      svg: '<svg id="older-version"/>',
      defaultAvailableToAllTeams: false,
    })
    await seedBotFaces()
    expect(await faceSvg('05-rembrandt')).toBe(builtIn)
    expect(await faceUnavailable(teamId.toHexString(), '05-rembrandt')).toBe(true)
  })

  test('seeding again leaves a face an admin added alone', async () => {
    await upsertFace('33-own', { svg: '<svg id="own"/>' })
    await seedBotFaces()
    expect(await faceSvg('33-own')).toBe('<svg id="own"/>')
  })

  test('seeding writes every face in one batch', async () => {
    const bulk = spyOn(Collection.prototype, 'bulkWrite')

    await seedBotFaces()
    expect(bulk).toHaveBeenCalledTimes(1)
    bulk.mockRestore()
  })

  test('a face closed to teams is picked only by a team whose list has it', async () => {
    expect(
      await upsertFace('31-closed', { svg: '<svg/>', defaultAvailableToAllTeams: false }),
    ).toBe(true)
    expect(await faceUnavailable(teamId.toHexString(), '31-closed')).toBe(true)
    expect(await setTeamFaces(teamId.toHexString(), ['31-closed'])).toBe(true)
    expect(await faceUnavailable(teamId.toHexString(), '31-closed')).toBe(false)
    expect(await faceUnavailable(other.toHexString(), '31-closed')).toBe(true)
    expect(await pickableFaces(teamId.toHexString())).toContain('31-closed')
    expect(await pickableFaces(other.toHexString())).not.toContain('31-closed')
    expect(await setTeamFaces(new ObjectId().toHexString(), [])).toBe(false)
  })

  test('the seasonal face ships closed, a new face needs a picture, and an unknown face is unavailable', async () => {
    expect(await faceUnavailable(other.toHexString(), '30-christmas-napoleon')).toBe(true)
    expect(await upsertFace('32-new', {})).toBe(false)
    expect(await faceUnavailable(other.toHexString(), '99-missing')).toBe(true)
    expect(await faceUnavailable(other.toHexString(), undefined)).toBe(false)
  })
})
