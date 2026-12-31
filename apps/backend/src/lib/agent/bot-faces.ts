import { readdir, readFile } from 'node:fs/promises'

import { ObjectId } from 'mongodb'

import { db } from '@/lib/db'
import { teams } from '@/lib/identity/shared'

/** A face a Bot can wear: its picture, and whether every team may pick it. */
export type BotFaceDoc = {
  /** The face's name, such as `05-rembrandt`. */
  _id: string
  svg: string
  /** When false, only a team whose `availableFaces` lists this face can pick it. */
  defaultAvailableToAllTeams: boolean
}

const botFaces = () => db().collection<BotFaceDoc>('botFaces')

// Faces that start closed to teams, until an admin lists them on a team.
const CLOSED_BY_DEFAULT = new Set(['30-christmas-napoleon'])

/** Adds the built-in faces that are not stored yet; faces an admin changed are left alone. */
export async function seedBotFaces(): Promise<void> {
  const dir = new URL('./bot-faces/', import.meta.url)
  const files = (await readdir(dir)).filter((file) => file.endsWith('.svg'))

  await botFaces().bulkWrite(
    await Promise.all(
      files.map(async (file) => {
        const name = file.slice(0, -4)

        return {
          updateOne: {
            filter: { _id: name },
            update: {
              $setOnInsert: {
                svg: await readFile(new URL(file, dir), 'utf8'),
                defaultAvailableToAllTeams: !CLOSED_BY_DEFAULT.has(name),
              },
            },
            upsert: true,
          },
        }
      }),
    ),
    { ordered: false },
  )
}

/** The names of the faces this team can see and pick, in catalog order. */
export async function pickableFaces(teamId: string | null | undefined): Promise<string[]> {
  const team =
    teamId && ObjectId.isValid(teamId)
      ? await teams().findOne({ _id: new ObjectId(teamId) }, { projection: { availableFaces: 1 } })
      : null
  const faces = await botFaces()
    .find(
      { $or: [{ defaultAvailableToAllTeams: true }, { _id: { $in: team?.availableFaces ?? [] } }] },
      { projection: { _id: 1 } },
    )
    .sort({ _id: 1 })
    .toArray()

  return faces.map((face) => face._id)
}

/** True when `name` is set but this team cannot pick it. */
export async function faceUnavailable(
  teamId: string | null | undefined,
  name: string | null | undefined,
): Promise<boolean> {
  return !!name && !(await pickableFaces(teamId)).includes(name)
}

export async function faceSvg(name: string): Promise<string | null> {
  return (await botFaces().findOne({ _id: name }, { projection: { svg: 1 } }))?.svg ?? null
}

/** Creates a face or changes its picture or flag. A new face needs its `svg`. */
export async function upsertFace(
  name: string,
  { svg, defaultAvailableToAllTeams }: { svg?: string; defaultAvailableToAllTeams?: boolean },
): Promise<boolean> {
  const stored = await botFaces().findOne({ _id: name }, { projection: { _id: 1 } })

  if (!stored) {
    if (!svg) return false
    await botFaces().insertOne({
      _id: name,
      svg,
      defaultAvailableToAllTeams: defaultAvailableToAllTeams ?? true,
    })
  } else {
    await botFaces().updateOne(
      { _id: name },
      {
        $set: {
          ...(svg === undefined ? {} : { svg }),
          ...(defaultAvailableToAllTeams === undefined ? {} : { defaultAvailableToAllTeams }),
        },
      },
    )
  }

  return true
}

/** Sets the faces, beyond the open ones, that a team can pick. False if the team is unknown. */
export async function setTeamFaces(teamId: string, names: string[]): Promise<boolean> {
  if (!ObjectId.isValid(teamId)) return false

  const result = await teams().updateOne(
    { _id: new ObjectId(teamId) },
    { $set: { availableFaces: names } },
  )

  return result.matchedCount > 0
}

export const FACE_REFUSED = ' A face this team cannot pick is refused with the list it can.'
export const faceRefusal = async (teamId: string | null | undefined, avatar?: string) => ({
  error: `The face ${String(avatar)} is not available to this team. Pick one from available_faces.`,
  available_faces: await pickableFaces(teamId),
})
