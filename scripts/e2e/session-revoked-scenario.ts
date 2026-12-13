// A session ended elsewhere (signed out from another device, or expired) while the app is open:
// an agent route refuses it, and the app signs out instead of asking again and again, saying why.
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

import type { Scenario } from './ui.ts'

const BACKEND_DIR = resolve(import.meta.dirname, '../../apps/backend')

/** Ends every sign-in of `email`, as Sign out of all devices does. */
function revokeSessions(mongoUri: string, email: string): void {
  const run = `
    import { MongoClient } from 'mongodb'
    const [uri, email] = process.argv.slice(1)
    const client = await new MongoClient(uri).connect()
    const db = client.db('nuphos_e2e')
    const user = await db.collection('users').findOne({ email })
    await db.collection('user_sessions').deleteMany({ userId: user._id.toHexString() })
    await client.close()`

  execFileSync('bun', ['-e', run, mongoUri, email], { cwd: BACKEND_DIR, timeout: 10_000 })
}

// Last: it signs the app out.
export const sessionRevokedScenario: Scenario = {
  name: 'a session revoked mid-use: an agent route refuses it and the app signs out, saying why',
  expected: /"status":401/,
  run: async (page, stack) => {
    revokeSessions(stack.mongoUri, stack.email)
    // The Chats list refresh polls every few seconds. The app signs out only if the refusal
    // still reads as `unauthorized` across IPC; it used to arrive as a bare message.
    await page.getByRole('button', { name: 'Continue with email' }).waitFor()
    // It says why, after the reload that signing out takes.
    await page.getByRole('heading', { name: 'Sign in again' }).waitFor()
    await page
      .getByText('Your session expired or was signed out. Sign in again to continue.')
      .waitFor()
  },
}
