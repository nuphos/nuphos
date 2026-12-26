#!/usr/bin/env node
// Fails when a route id at the given commit is gone or now stands for another method or path,
// unless `route-id-changes.json` records it: the id, and the method and path it had.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const REGISTRY = 'apps/backend/src/generated/route-registry'
export const CHANGES = 'apps/backend/src/routes/registry/route-id-changes.json'

const ROW = /'([\w.]+)':\s*\{\s*method:\s*'(\w+)',\s*path:\s*("(?:[^"\\]|\\.)*")/gu

/** Route id to `METHOD /path` for the rows in the text of `*.routes.ts` files. */
export function routeIds(text) {
  return new Map(
    [...text.matchAll(ROW)].map(([, id, method, quoted]) => [
      id,
      `${method.toUpperCase()} ${JSON.parse(quoted)}`,
    ]),
  )
}

/** Ids in `base` that `head` lacks or gives another route, and that `changes` does not record. */
export function changedIds(base, head, changes) {
  return [...base]
    .filter(([id, route]) => head.get(id) !== route && changes[id] !== route)
    .map(([id, route]) => ({ id, was: route, now: head.get(id) }))
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
}

/** The text of every routes file at `base`. An unknown `base` throws. */
function registryAt(base) {
  const commit = git('rev-parse', '--verify', '--end-of-options', `${base}^{commit}`).trim()
  const files = git('ls-tree', '--name-only', commit, '--', `${REGISTRY}/`)
    .split('\n')
    .filter((file) => file.endsWith('.routes.ts'))

  return files.map((file) => git('show', `${commit}:${file}`)).join('\n')
}

function main() {
  const base = routeIds(registryAt(process.argv[2] ?? 'origin/main'))
  const head = readdirSync(REGISTRY)
    .filter((name) => name.endsWith('.routes.ts'))
    .map((name) => readFileSync(path.join(REGISTRY, name), 'utf8'))
  const changes = existsSync(CHANGES) ? JSON.parse(readFileSync(CHANGES, 'utf8')) : {}

  if (base.size === 0) throw new Error(`No route ids found in ${REGISTRY} at the base commit`)
  const changed = changedIds(base, routeIds(head.join('\n')), changes)

  for (const { id, was, now } of changed) {
    const state = now ? `now ${now}` : 'gone'

    console.error(
      `${id} was ${was} and is ${state}. Generated clients call routes by ` +
        `id, so keep it. If the change is intended, add "${id}": ${JSON.stringify(was)} to ${CHANGES}.`,
    )
  }
  console.log(`${base.size} route ids compared, ${changed.length} changed without a record`)
  if (changed.length > 0) process.exitCode = 1
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main()
