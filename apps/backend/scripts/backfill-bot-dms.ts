#!/usr/bin/env bun
// One-off for #7440: marks the Bot-to-Bot chats opened before `botToBot` existed (#7234) and
// pre-#7473 same-owner Bot DMs mistakenly written with `group: true` (#7543), so every list reads
// them as Bot DMs. A non-group chat qualifies when it holds exactly two Bots, no person but its
// owner, and no human spoke in it. A `group: true` chat qualifies only when it has two Bots, no
// other humans, no human-configured group settings or membership history, at least one agent post,
// and zero human or system posts. Applying sets `botToBot: true` and unsets `group`, and is
// idempotent.
//
// Flags:
//   --list           print matching sessionIds (save this before --apply as the rollback record:
//                    reversing a misgrouped entry is `$set: { group: true }, $unset: { botToBot: "" }`)
//   --before <ISO>   only consider `group: true` chats created before this timestamp (e.g. the
//                    backend-v0.195.0 deploy time)
//   --apply          write the changes; dry run otherwise

import { findLegacyBotDms, markBotDms } from '../src/lib/agent/bot-dm-backfill'
import { closeDb, connectDb } from '../src/lib/db'

function parseBefore(argv: string[]): Date | undefined {
  const index = argv.indexOf('--before')

  if (index === -1) return undefined
  const raw = argv[index + 1]

  if (!raw || raw.startsWith('--')) throw new Error('--before requires an ISO-8601 timestamp')
  const parsed = new Date(raw)

  if (Number.isNaN(parsed.getTime())) throw new Error(`Invalid --before timestamp: ${raw}`)

  return parsed
}

const apply = process.argv.includes('--apply')
const before = parseBefore(process.argv)

await connectDb()
try {
  const found = await findLegacyBotDms({ before })

  console.log(
    `${String(found.scanned)} unmarked two-Bot chats scanned, ${String(found.legacy.length)} are Bot DMs ` +
      `(${String(found.misgrouped)} with group: true, ${String(found.duplicatePairs)} Bot pairs have more than one)`,
  )
  if (process.argv.includes('--list')) for (const id of found.legacy) console.log(id)
  if (apply) console.log(`marked ${String(await markBotDms(found.legacy, { before }))}`)
  else console.log('dry run: nothing written, pass --apply to mark them')
} finally {
  await closeDb()
}
