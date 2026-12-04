// `bun run e2e`: the Desktop app against a real backend, database and OpenAB, with a
// deterministic agent in place of a model. Each scenario is a flow a person takes.
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { backendFailures, backendLines } from './backend-log.ts'
import { startDesktop } from './desktop.ts'
import { artifacts, stopAll } from './processes.ts'
import { shards } from './shards.ts'
import { startStack } from './stack.ts'

import type { Desktop } from './desktop.ts'

const shard = process.env.E2E_SHARD

if (shard && !(shard in shards))
  throw new Error(`E2E_SHARD=${shard} is none of ${Object.keys(shards).join(', ')}`)
// Without a shard, every shard in turn, each in a process and on a stack of its own as on CI:
// one stack cannot run them back to back, since each starts from a new sign-in.
if (!shard) {
  for (const name of Object.keys(shards)) {
    const dir = `${artifacts}/${name}`

    mkdirSync(dir, { recursive: true })
    const { status } = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      stdio: 'inherit',
      env: { ...process.env, E2E_SHARD: name, E2E_ARTIFACTS: dir },
    })

    if (status !== 0) process.exit(1)
  }
  process.exit(0)
}
const selected = shards[shard]

let desktop: Desktop | undefined
let failed = false

try {
  console.log(`Artifacts: ${artifacts}`)
  const stack = await startStack()

  desktop = await startDesktop(stack.apiUrl)
  desktop.page.setDefaultTimeout(30_000)
  for (const [index, scenario] of selected.entries()) {
    await desktop.traceNextScenario()
    const from = backendLines()

    await scenario.run(desktop.page, stack, desktop)
    const failures = backendFailures(from, scenario.expected)

    await desktop.page.screenshot({ path: `${artifacts}/${String(index + 1)}.png` })
    if (failures.length > 0)
      throw new Error(`"${scenario.name}" made the backend fail:\n${failures.join('\n')}`)
    console.log(`PASS ${scenario.name}`)
  }
  console.log('PASS Desktop end-to-end (real backend, MongoDB and OpenAB; fixture agent)')
} catch (error) {
  failed = true
  console.error(error)
  console.error(`FAIL: logs, the last screenshot and trace.zip are in ${artifacts}`)
} finally {
  await desktop?.close(failed)
  await stopAll()
  if (desktop) rmSync(desktop.profile, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
