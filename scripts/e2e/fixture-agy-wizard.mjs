#!/usr/bin/env node
// The scenario's `agy`, not signed in: only its own wizard (no arguments, as in a terminal) signs it in,
// by writing the token file that `agy models` looks for under HOME.
import { mkdirSync, existsSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { join } from 'node:path'

const args = process.argv.slice(2)
const dir = join(process.env.HOME ?? '', '.gemini', 'antigravity-cli')
const token = join(dir, 'antigravity-oauth-token')

if (args.includes('--version')) console.log('1.5.28')
else if (args[0] === 'models') process.exit(existsSync(token) ? 0 : 1)
else if (args.length > 0) process.exit(1)
else {
  const lines = createInterface({ input: process.stdin })

  console.log(
    `Antigravity sign-in wizard (home ${process.env.HOME}, file storage ${process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE})`,
  )
  console.log('Press Enter to sign in with your business account')
  lines.once('line', () => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(token, 'e2e-token')
    console.log('Signed in. You can close this terminal.')
    lines.close()
    setInterval(() => {}, 1 << 30)
  })
}
