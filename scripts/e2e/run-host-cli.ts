// `bun run e2e:host-cli`: a run on a computer that has its own Claude Code on PATH, as a
// developer's does, never runs it: the Desktop finds only the fixtures (#5599).
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'

import { startDesktop } from './desktop.ts'
import { artifacts, logPath, stopAll, until } from './processes.ts'
import { signInScenarios } from './sign-in-scenarios.ts'
import { startStack } from './stack.ts'

// The developer's home stands in for this computer's: Claude Code's installer puts `claude`
// in ~/.local/bin, which is also on their PATH.
const hostHome = join(artifacts, 'host-home')
const hostBin = join(hostHome, '.local', 'bin')
const ran = join(artifacts, 'host-claude-ran')
let failed = false

// The Desktop also looks in these folders, and would find and run a claude there instead of ours.
const other = ['/usr/local/bin', '/opt/homebrew/bin']
  .map((dir) => join(dir, 'claude'))
  .find(existsSync)

if (other) {
  // CI must always run the check, so a runner with its own claude fails it instead.
  console.log(`SKIP ${other} exists, so this check cannot see whether the Desktop runs ours`)
  process.exit(process.env.CI ? 1 : 0)
}
mkdirSync(hostBin, { recursive: true })
writeFileSync(
  join(hostBin, 'claude'),
  `#!/bin/sh\necho "$*" >> '${ran}'\necho '2.1.326 (Claude Code)'\n`,
)
chmodSync(join(hostBin, 'claude'), 0o755)

try {
  console.log(`Artifacts: ${artifacts}`)
  // The fixture computers start first: they must not find this computer's claude either.
  const stack = await startStack()

  process.env.HOME = hostHome
  process.env.PATH = `${hostBin}${delimiter}${process.env.PATH ?? ''}`
  const { page } = await startDesktop(stack.apiUrl)

  page.setDefaultTimeout(30_000)
  for (const scenario of signInScenarios) await scenario.run(page, stack)
  await until('the Desktop to look for Claude Code', async () =>
    readFileSync(logPath('desktop'), 'utf8').includes('CLI checked {"provider":"claude-code"'),
  )
  if (existsSync(ran))
    throw new Error(`The Desktop ran this computer's claude: ${readFileSync(ran, 'utf8').trim()}`)
} catch (error) {
  failed = true
  console.error(error)
} finally {
  await stopAll()
}
process.exit(failed ? 1 : 0)
