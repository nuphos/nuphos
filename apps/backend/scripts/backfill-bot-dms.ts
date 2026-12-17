#!/usr/bin/env bun
// One-off for #7440: marks the Bot-to-Bot chats opened before `botToBot` existed (#7234) and
// pre-#7473 same-owner Bot DMs mistakenly written with `group: true` (#7543), so every list reads
// them as Bot DMs. A non-group chat qualifies when it holds exactly two Bots, no person but its
// owner, and no human spoke in it. A `group: true` chat qualifies only when it has two Bots, no
// other humans, no human-configured group settings or membership history, at least one agent post,
// and zero human or system posts. Applying sets `botToBot: true` and unsets `group`, and is
// idempotent. Dry run unless --apply; --list prints the chat ids.

import { findLegacyBotDms, markBotDms } from '../src/lib/agent/bot-dm-backfill'
import { closeDb, connectDb } from '../src/lib/db'

const apply = process.argv.includes('--apply')

await connectDb()
try {
  const found = await findLegacyBotDms()

  console.log(
    `${String(found.scanned)} unmarked two-Bot chats scanned, ${String(found.legacy.length)} are Bot DMs ` +
      `(${String(found.misgrouped)} with group: true, ${String(found.duplicatePairs)} Bot pairs have more than one)`,
  )
  if (process.argv.includes('--list')) for (const id of found.legacy) console.log(id)
  if (apply) console.log(`marked ${String(await markBotDms(found.legacy))}`)
  else console.log('dry run: nothing written, pass --apply to mark them')
} finally {
  await closeDb()
}
