// Sealed copies of what a team wrote before it turned encryption on (nuphos/nuphos#7151). Each
// member's app seals their own conversations: it takes the next records here, gives their sealed
// texts back, then opens what was stored and says it reads the same. What the records themselves
// hold stays as it is.

import { createHash, randomUUID } from 'node:crypto'

import { MongoServerError, ObjectId } from 'mongodb'
import { z } from 'zod'

import { agentConversations } from '@/lib/agent/db/shared'
import { db } from '@/lib/db'
import { AppError } from '@/lib/errors'
import { isEnvelope } from '@/lib/identity/encryption'
import { teams } from '@/lib/identity/shared'
import { sourceOf, sourcesOf } from '@/lib/older-records'

import type { AgentConversation } from '@/lib/agent/db/shared'
import type { Owner, Source } from '@/lib/older-records'

/** A sealed copy of one record's texts, in their order, for as long as `revision` is theirs. */
type SealedCopy = {
  _id: string
  teamId: string
  sessionId: string
  /** The conversation its texts are sealed for: a report's are its reader's. */
  sealFor: string
  /** A message's place in its conversation. */
  index?: number
  revision: string
  /** Absent on a record whose copy would not fit in a document. */
  sealed?: string[]
  /** Names what one app stored, so another's copy is not taken for it. */
  copyId: string
  /** When an app opened the stored copy and it read the same. */
  checkedAt?: Date
}

const BATCH = 50
const BATCH_BYTES = 2_000_000
/** A document holds 16 MB. */
const COPY_BYTES = 12_000_000

export const sealedCopies = () => db().collection<SealedCopy>('agent_sealed_copies')

export async function setupSealedCopyIndexes(): Promise<void> {
  await sealedCopies().createIndex({ sessionId: 1, index: -1 })
}

const revisionOf = ({ sealFor, words }: Source) =>
  createHash('sha256')
    .update(JSON.stringify([sealFor, words]))
    .digest('hex')
/** What the words take once sealed: a third more, and the envelope around each. */
const sealedBytes = (words: string[]) =>
  words.reduce((sum, text) => sum + (Buffer.byteLength(text) * 4) / 3 + 130, 0)

/** Stores a copy, unless a checked one of the same words is there. */
const store = async (
  { teamId }: Owner,
  source: Source,
  copy: Pick<SealedCopy, 'sealed' | 'checkedAt'>,
) => {
  const { id, sessionId, sealFor, index } = source

  const revision = revisionOf(source)

  try {
    await sealedCopies().replaceOne(
      { _id: id, $nor: [{ revision, checkedAt: { $exists: true } }] },
      {
        teamId,
        sessionId,
        sealFor,
        ...(index !== undefined && { index }),
        revision,
        copyId: randomUUID(),
        ...copy,
      },
      { upsert: true },
    )
  } catch (error) {
    // The checked copy, or one another app stored at the same moment.
    if (!(error instanceof MongoServerError && error.code === 11000)) throw error
  }
}

/** When the team turned encryption on, if it is. */
async function encryptedSince(teamId: string): Promise<Date | undefined> {
  const team = await teams().findOne(
    { _id: new ObjectId(teamId) },
    { projection: { encryption: 1 } },
  )

  return team?.encryption && team.encryption.state !== 'off' ? team.encryption.since : undefined
}

/** Whose records are asked for, and those an app goes on without for now. */
type Asked = { owner: Owner; since: Date; skip: ReadonlySet<string> }

/** The records of one conversation, its messages from `index` on, that have no checked copy of
 *  their words yet: as many as one answer carries. */
async function waitingFrom(
  index: number,
  conversation: AgentConversation,
  { owner, since, skip }: Asked,
) {
  const { sessionId } = conversation
  const checked = new Map<string, string>()
  const records: OlderRecord[] = []
  let skipped = false
  let bytes = 0

  for await (const { _id, revision } of sealedCopies().find(
    // A record without a place in the conversation is always looked at.
    { sessionId, checkedAt: { $exists: true }, index: { $not: { $lt: index } } },
    { projection: { revision: 1 } },
  ))
    checked.set(_id, revision)

  for await (const source of sourcesOf(conversation, owner, since, index)) {
    const { id, sealFor, words } = source
    const revision = revisionOf(source)

    if (!words.length || checked.get(id) === revision) continue
    if (skip.has(id)) {
      skipped = true
      continue
    }
    const copy = await sealedCopies().findOne({ _id: id, revision })
    const size = sealedBytes(words)

    if (size > COPY_BYTES) {
      await store(owner, source, { checkedAt: new Date() })
      continue
    }
    bytes += size
    if (records.length && bytes > BATCH_BYTES) break
    records.push({
      id,
      for: sealFor,
      revision,
      texts: words,
      ...(copy?.sealed && { copy: { id: copy.copyId, sealed: copy.sealed } }),
    })
    if (records.length === BATCH) break
  }

  return { records, skipped }
}

/** The next records of one conversation. Going on from its last checked message finds them at
 *  once; only its whole length says that there are none. */
async function waitingIn(conversation: AgentConversation, asked: Asked) {
  const last = await sealedCopies().findOne(
    {
      sessionId: conversation.sessionId,
      index: { $exists: true },
      checkedAt: { $exists: true },
    },
    { sort: { index: -1 }, projection: { index: 1 } },
  )
  const next = last?.index && (await waitingFrom(last.index, conversation, asked))

  return next && next.records.length ? next : waitingFrom(0, conversation, asked)
}

type OlderRecord = {
  id: string
  /** The conversation its texts are sealed for. */
  for: string
  revision: string
  texts: string[]
  /** What is stored already, for an app to open and check. */
  copy?: { id: string; sealed: string[] }
}

/** The next records of this member to seal or check, and how many conversations are left. */
export async function nextOlder(
  owner: Owner,
  skip: ReadonlySet<string> = new Set(),
): Promise<{ records: OlderRecord[]; conversations: number }> {
  const since = await encryptedSince(owner.teamId)
  const none = { records: [], conversations: 0 }

  if (!since) return none
  const waiting = { ...owner, createdAt: { $lt: since }, olderSealedAt: { $exists: false } }

  const left = () => agentConversations().countDocuments(waiting)

  for await (const conversation of agentConversations()
    .find(waiting)
    .sort({ _id: 1 })
    .limit(BATCH)) {
    const { records, skipped } = await waitingIn(conversation, { owner, since, skip })

    if (records.length) return { records, conversations: await left() }
    if (!skipped)
      await agentConversations().updateOne(
        { _id: conversation._id },
        { $set: { olderSealedAt: new Date() } },
      )
  }

  return { ...none, conversations: await left() }
}

const record = { id: z.string().max(200), revision: z.string().length(64) }

export const olderCopies = z.object({
  records: z
    .array(
      z.union([
        z.object({ ...record, sealed: z.array(z.string()) }).strict(),
        z.object({ ...record, checked: z.string().uuid() }).strict(),
      ]),
    )
    .min(1)
    .max(BATCH),
})

/** Stores sealed copies, or that a stored one was checked. One whose record changed is left for the next round. */
export async function saveOlder(
  owner: Owner,
  { records }: z.infer<typeof olderCopies>,
): Promise<{ saved: number }> {
  if (!(await encryptedSince(owner.teamId)))
    throw new AppError(409, 'team_not_encrypted', 'This team is not end-to-end encrypted')
  let saved = 0

  for (const given of records) {
    const source = await sourceOf(given.id, owner)

    if (!source || revisionOf(source) !== given.revision) continue

    if ('checked' in given) {
      const { matchedCount } = await sealedCopies().updateOne(
        { _id: source.id, revision: given.revision, copyId: given.checked },
        { $set: { checkedAt: new Date() } },
      )

      saved += matchedCount
      continue
    }
    const { sealed } = given

    if (sealed.length !== source.words.length || !sealed.every(isEnvelope))
      throw new AppError(400, 'invalid_request', 'Each text must be sealed')
    await store(owner, source, { sealed })
    saved++
  }

  return { saved }
}
