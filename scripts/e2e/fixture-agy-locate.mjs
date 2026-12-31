#!/usr/bin/env node
// An `agy` outside PATH, for the scenario that locates it by hand: `models` cannot tell whether it
// is signed in (it fails without the sign-in message) until a `signed-in` file sits beside it.
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

const [command] = process.argv.slice(2)

if (command === '--version') console.log('1.5.28')
else if (command === 'models' && existsSync(join(dirname(process.argv[1]), 'signed-in'))) {
  console.log('gemini-e2e')
} else {
  console.error('the Antigravity service did not answer')
  process.exit(1)
}
