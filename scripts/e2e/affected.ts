// Which e2e shards a pull request's change reaches, so CI runs only those (#5669).
// `bun scripts/e2e/affected.ts <shard>` with E2E_CHANGED, the changed paths separated by
// spaces, writes run=true or run=false to $GITHUB_OUTPUT. Without E2E_CHANGED every
// shard runs, which is what every event but a pull request gets.
//
// A change reaches a shard when the shard's scenarios import the changed file, directly
// or through another file in scripts/e2e. Anything else reaches every shard: the app,
// the backend, OpenAB, run.ts, this file, or a file under scripts/e2e no scenario imports.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const prefix = 'scripts/e2e/'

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

function localImports(file: string): string[] {
  const source = readFileSync(join(here, file), 'utf8')
  const specifiers = [...source.matchAll(/(?:from |import\()'(\.\/[^']+)'/gu)].map((m) => m[1])
  return specifiers.map((specifier) => relative(here, join(here, dirname(file), specifier)))
}

// Every file under scripts/e2e the given files load, the files included.
export function closure(files: string[]): Set<string> {
  const seen = new Set<string>()
  const queue = [...files]
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file) || !existsSync(join(here, file))) continue
    seen.add(file)
    queue.push(...localImports(file))
  }
  return seen
}

// The shards in run.ts, by E2E_SHARD value, each with the files its scenarios come from.
export function shardRoots(
  run = readFileSync(join(here, 'run.ts'), 'utf8'),
): Map<string, string[]> {
  const fileOf = new Map<string, string>()
  for (const [, names, file] of run.matchAll(/^import \{([^}]+)\} from '\.\/([^']+)'/gmu))
    for (const name of names.split(',')) fileOf.set(name.trim(), file)

  const table = /^const shards: Record<string, Scenario\[\]> = \{\n([\s\S]*?)\n\}/mu.exec(run)?.[1]
  if (!table) throw new Error('run.ts has no `const shards` table')
  const roots = new Map<string, string[]>()
  for (const line of table.split('\n')) {
    const [, key, value] = /^ {2}'?(\w+)'?(?:: (\w+))?,$/u.exec(line) ?? []
    if (!key) throw new Error(`Unexpected line in run.ts's shards table: ${line}`)
    const list = new RegExp(
      `^const ${value ?? key}: Scenario\\[\\] = \\[\\n([\\s\\S]*?)\\n\\]`,
      'mu',
    )
    const body = list.exec(run)?.[1]
    if (!body) throw new Error(`run.ts has no scenario list for shard ${key}`)
    const names = [...body.matchAll(/^ {2}(?:\.\.\.)?(\w+),$/gmu)].map((m) => m[1])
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
  console.log(
    shards
      ? `The change reaches ${shards.join(', ') || 'no shard'}; shard ${shard} ${run ? 'runs' : 'is skipped'}.`
      : `Not a pull request, or no changed paths given: shard ${shard} runs.`,
  )
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `run=${String(run)}\n`)
}
