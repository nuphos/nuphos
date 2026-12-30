import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

import type { Stack } from './stack.ts'

const BACKEND_DIR = resolve(import.meta.dirname, '../../apps/backend')

/** Hands a Bot to another member, as if they had made it. No route does this, so Mongo does. */
export function handOver(stack: Stack, botId: string, userId: string) {
  const script = `
    import { MongoClient } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    await client.db('nuphos_e2e').collection('agent_conversations')
      .updateOne({ sessionId: process.argv[2] }, { $set: { userId: process.argv[3] } })
    await client.close()`

  execFileSync('bun', ['-e', script, stack.mongoUri, botId, userId], {
    cwd: BACKEND_DIR,
    timeout: 10_000,
  })
}
