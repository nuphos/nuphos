// Which e2e shards a pull request's change reaches, so CI runs only those (#5669).
// `bun scripts/e2e/affected.ts <shard>` reads the changed paths from E2E_CHANGED and
// writes run=true or run=false to $GITHUB_OUTPUT; without E2E_CHANGED every shard runs.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const prefix = 'scripts/e2e/'
// The runner, the shard table and this file decide what runs where: a change to one runs everything.
const decides = new Set(['run.ts', 'shards.ts', 'affected.ts'])

// The suites the standalone leg runs, each a script of its own (the e2e job in ci.yml).
export const standaloneEntries = [
  'run-entry-points.ts',
  'run-host-cli.ts',
  'run-bot-onboarding.ts',
  'run-chat-switch.ts',
  'run-session-homes.ts',
  'run-printed-key.ts',
  'run-agent-reset.ts',
  'run-steer-ack.ts',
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

// Every file under scripts/e2e the given files load, the files included. It does not walk into
// the files in `decides`: they pick what runs, and through shards.ts they name every scenario.
export function closure(files: string[]): Set<string> {
  const seen = new Set<string>()
  const queue = [...files]

  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file) || decides.has(file) || !existsSync(join(here, file))) continue
    seen.add(file)
    queue.push(...localFiles(file))
  }

  return seen
}

// The shards in shards.ts, by E2E_SHARD value, each with the files its scenarios come from.
export function shardRoots(
  run = readFileSync(join(here, 'shards.ts'), 'utf8'),
): Map<string, string[]> {
  const fileOf = new Map<string, string>()

  for (const [, names, file] of run.matchAll(/^import \{([^}]+)\} from '\.\/([^']+)'/gmu))
    for (const name of names.split(',')) fileOf.set(name.trim(), file)

  const table = /^export const shards: Record<string, Scenario\[\]> = \{\n([\s\S]*?)\n\}/mu.exec(
    run,
  )?.[1]

  if (!table) throw new Error('shards.ts has no `export const shards` table')
  const roots = new Map<string, string[]>()

  for (const line of table.split('\n')) {
    const [, key, value] = /^ {2}'?(\w+)'?(?:: (\w+))?,$/u.exec(line) ?? []

    if (!key) throw new Error(`Unexpected line in the shards table: ${line}`)
    const list = new RegExp(
      `^const ${value ?? key}: Scenario\\[\\] = \\[\\n([\\s\\S]*?)\\n\\]`,
      'mu',
    )
    const body = list.exec(run)?.[1]

    if (!body) throw new Error(`shards.ts has no scenario list for shard ${key}`)
    // Every imported name the list uses, so a scenario written inline counts as well.
    const names = [...body.matchAll(/\b\w+\b/gu)].map((m) => m[0])

    roots.set(key, [...new Set(names.flatMap((name) => fileOf.get(name) ?? []))])
  }

  return roots
}

// The shards the changed paths reach; every shard and the standalone leg when unsure.
export function affectedShards(changed: string[], roots = shardRoots()): string[] {
  const reach = new Map([...roots].map(([shard, files]) => [shard, closure(files)]))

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
  // Throwaway evidence branch for #5858: only shard 1 runs.
  const run = shard === '1'
  const verdict = run ? 'runs' : 'is skipped'

  console.log(
    shards
      ? `The change reaches ${shards.join(', ') || 'no shard'}; shard ${shard} ${verdict}.`
      : `Not a pull request, or no changed paths given: shard ${shard} runs.`,
  )
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `run=${String(run)}\n`)
}
