// Sealed copies of what the signed-in member wrote before their team turned encryption on
// (nuphos/nuphos#7151). The backend lists the records; this app seals each text, then opens what
// was stored and says that it reads the same.

import { signedIn } from '../account-request.ts'
import { call } from '../atlas/client.ts'

import { keyIn, openField, sealField } from './envelope.ts'
import { keysFor } from './held-keys.ts'

import type { Place } from './envelope.ts'

type Older = {
  id: string
  /** The conversation its texts are sealed for. */
  for: string
  revision: string
  texts: string[]
  copy?: { id: string; sealed: string[] }
}

/** Not the place of a message sealed as it was written: the backend held this one in plain text. */
const placeOf = (teamId: string, recordId: string): Place => ({
  teamId,
  kind: 'message',
  recordId,
  field: 'older',
})

function readsTheSame(keys: Map<number, Buffer>, at: Place, { texts, copy }: Older) {
  try {
    return (
      copy?.sealed.length === texts.length &&
      copy.sealed.every((one, index) => openField(keyIn(keys), at, one) === texts[index])
    )
  } catch {
    return false
  }
}

/** A record is given to be sealed, then to be checked. One given this often does not get there. */
const ROUNDS = 4
/** So many that fail are not about the records. */
const MOST_SKIPPED = 20

async function sealAll(teamId: string) {
  const route = `/teams/${encodeURIComponent(teamId)}/encryption/older`
  const given = new Map<string, number>()
  const skipped: string[] = []
  let left = Infinity

  for (;;) {
    const keys = await keysFor(teamId)
    const version = Math.max(...keys.keys())
    const key = keys.get(version)

    if (!key) throw new Error('this device holds no team key yet')
    const query = skipped.length
      ? `?${new URLSearchParams(skipped.map((id): [string, string] => ['skip', id]))}`
      : ''
    const next = await call<{ records: Older[]; conversations: number }>(
      'GET',
      route + query,
      undefined,
      { timeoutMs: 60_000 },
    )

    if (!next.records.length) {
      if (!next.conversations) return
      if (next.conversations >= left) throw new Error(`${next.conversations} are not finished`)
      left = next.conversations
      continue
    }
    const records = next.records.flatMap<{ id: string; revision: string }>((record) => {
      const { id, revision, texts, copy } = record
      const at = placeOf(teamId, record.for)
      const rounds = (given.get(id) ?? 0) + 1

      given.set(id, rounds)
      if (rounds > ROUNDS) {
        skipped.push(id)

        return []
      }
      if (copy && readsTheSame(keys, at, record)) return [{ id, revision, checked: copy.id }]

      return [{ id, revision, sealed: texts.map((text) => sealField(key, version, at, text)) }]
    })

    if (skipped.length > MOST_SKIPPED) throw new Error('too many records could not be sealed')
    if (records.length) await call('POST', route, { records }, { timeoutMs: 60_000 })
  }
}

/** Each team's sign-in under which the copies are being made, or are all made. */
const started = new Map<string, AbortSignal>()

async function sealOnce(teamId: string) {
  const { signal } = await signedIn()

  if (started.get(teamId) === signal) return
  started.set(teamId, signal)
  try {
    await sealAll(teamId)
  } catch (error) {
    if (started.get(teamId) === signal) started.delete(teamId)
    throw error
  }
}

/** Makes the copies that are missing, once for a sign-in. One that fails starts again when called again. */
export const sealOlder = (teamId: string): Promise<void> =>
  sealOnce(teamId).catch((error: unknown) =>
    console.warn('[vault] older messages are not all sealed yet:', error),
  )
