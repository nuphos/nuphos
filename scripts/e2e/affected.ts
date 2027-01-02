// Which e2e shards (the chains under chains/) a pull request's change reaches (#5669).
// `bun scripts/e2e/affected.ts <shard>` reads the changed paths from E2E_CHANGED and
// writes run=true or run=false to $GITHUB_OUTPUT; without E2E_CHANGED every shard runs.
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const prefix = 'scripts/e2e/'
// This file and the config decide what runs where: a change to one runs everything. chain.ts is
// in every chain's closure, so a change to it does too.
const decides = new Set(['affected.ts', 'playwright.config.ts'])

// The suites the standalone leg runs, each a script of its own (the e2e job in ci.yml).
export const standaloneEntries = [
  'run-entry-points.ts',
  'run-host-cli.ts',
  'run-bot-onboarding.ts',
  'run-onboarding-tour.ts',
  'run-chat-switch.ts',
  'run-session-homes.ts',
  'run-printed-key.ts',
  'run-agent-reset.ts',
  'run-steer-ack.ts',
  'run-ci-wake.ts',
  'run-pr-autobind.ts',
  'run-transfer-stall.ts',
  'run-free-box-delete.ts',
  'run-free-box-reissue.ts',
  'run-bot-push.ts',
  'run-avatar.ts',
]

const fileName = /(["'`])((?:\.{1,2}\/)*[\w.-]+(?:\/[\w.-]+)*\.(?:[cm]?[jt]s|json|sh))\1/gu

// Every quoted file name, not only imports: stack.ts starts acp-fixture.mjs by path.
function localFiles(file: string): string[] {
  const source = readFileSync(join(here, file), 'utf8')
  const paths = [...source.matchAll(fileName)].map((m) =>
    relative(here, join(here, dirname(file), m[2])),
  )

  return paths.filter((path) => !path.startsWith('..') && existsSync(join(here, path)))
}

// Every file under scripts/e2e the given files load, the files included.
export function closure(files: string[]): Set<string> {
  const seen = new Set<string>()
  const queue = [...files]

  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file) || !existsSync(join(here, file))) continue
    seen.add(file)
    queue.push(...localFiles(file))
  }

  return seen
}

// The chains under chains/ by E2E_SHARD value, chains/<name>.ts each.
export function chainNames(): string[] {
  return readdirSync(join(here, 'chains'))
    .filter((file) => file.endsWith('.ts'))
    .map((file) => file.slice(0, -3))
}

// The shards the changed paths reach; every shard and the standalone leg when unsure.
export function affectedShards(changed: string[]): string[] {
  const reach = new Map(chainNames().map((name) => [name, closure([`chains/${name}.ts`])]))

  reach.set('standalone', closure(standaloneEntries))
  const all = [...reach.keys()]
  const hit = new Set<string>()

  for (const path of changed) {
    if (!path.startsWith(prefix)) return all
    const file = path.slice(prefix.length)

    if (decides.has(file)) return all

    // Unit tests of the scripts; the Dev scripts job runs them.
    if (file.endsWith('.test.ts')) continue
    const shards = all.filter((shard) => reach.get(shard)?.has(file))

    if (shards.length === 0) return all
    for (const shard of shards) hit.add(shard)
  }

  return all.filter((shard) => hit.has(shard))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const shard = process.argv[2]
  const changed = process.env.E2E_CHANGED?.trim()
  const shards = changed ? affectedShards(changed.split(/\s+/u)) : undefined
  const run = !shards || shards.includes(shard)
  const verdict = run ? 'runs' : 'is skipped'

  console.log(
    shards
      ? `The change reaches ${shards.join(', ') || 'no shard'}; shard ${shard} ${verdict}.`
      : `Not a pull request, or no changed paths given: shard ${shard} runs.`,
  )
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `run=${String(run)}\n`)
}
