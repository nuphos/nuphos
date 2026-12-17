#!/usr/bin/env bun
// One-off for #7440: marks the Bot-to-Bot chats opened before `botToBot` existed (#7234),
// so every list reads them as Bot DMs. A chat qualifies when it is not a group, holds
// exactly two Bots and no person but its owner, and that owner never spoke in it, which
// leaves a person's own chat with two Bots alone. It only ever adds the marker, so running
// it again changes nothing more. Dry run unless --apply; --list prints the chat ids.

import { findLegacyBotDms, markBotDms } from '../src/lib/agent/bot-dm-backfill'
import { closeDb, connectDb } from '../src/lib/db'

const apply = process.argv.includes('--apply')

await connectDb()
try {
  const found = await findLegacyBotDms()

  console.log(
    `${String(found.scanned)} unmarked two-Bot chats scanned, ${String(found.legacy.length)} are Bot DMs ` +
      `(${String(found.duplicatePairs)} Bot pairs have more than one)`,
  )
  if (process.argv.includes('--list')) for (const id of found.legacy) console.log(id)
  if (apply) console.log(`marked ${String(await markBotDms(found.legacy))}`)
  else console.log('dry run: nothing written, pass --apply to mark them')
} finally {
  await closeDb()
}
