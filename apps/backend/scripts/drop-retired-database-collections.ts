#!/usr/bin/env bun
// One-off for #7364: the specialized Database Connections feature has been
// retired, so these collections are no longer read or written by the backend.
// This inspects the retired collections (including any stored encrypted
// connection URIs in database_connections) and with --apply drops each
// non-empty or existing retired collection. Dry run unless --apply is passed.

import { closeDb, connectDb, db } from '../src/lib/db'

const RETIRED_COLLECTIONS = [
  'database_connections',
  'database_query_audits',
  'database_change_requests',
  'database_metric_samples',
  'database_alert_investigations',
] as const

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply')

  await connectDb()
  try {
    const existing = new Set(
      (await db().listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name),
    )
    let found = 0
    let dropped = 0

    for (const name of RETIRED_COLLECTIONS) {
      if (!existing.has(name)) {
        console.log(`${name}: absent`)
        continue
      }
      found += 1
      const count = await db().collection(name).countDocuments()

      if (apply) {
        await db().collection(name).drop()
        dropped += 1
        console.log(`${name}: dropped (${count} document(s))`)
      } else {
        console.log(`${name}: exists (${count} document(s))`)
      }
    }

    console.log(
      `${apply ? 'done' : 'dry-run'}: ${found} retired collection(s) present; ${dropped} dropped`,
    )
  } finally {
    await closeDb()
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
