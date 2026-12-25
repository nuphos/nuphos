#!/usr/bin/env node
// Fails when `route-lint-baseline.json`, the backend files each route rule still skips,
// lists a file that the baseline at the given commit does not.
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const BASELINE = 'apps/backend/route-lint-baseline.json'
const BACKEND = path.dirname(BASELINE)

/** Files in `head` that `base` does not list. A rule `base` lacks is new, so it is free to start. */
export function addedFiles(head, base) {
  return Object.entries(head).flatMap(([rule, files]) => {
    if (!base?.[rule]) return []
    const known = new Set(base[rule])

    return files.filter((file) => !known.has(file)).map((file) => ({ rule, file }))
  })
}

/** Entries that name no file, so a finished migration also leaves the list. */
export function missingFiles(head, exists) {
  return Object.entries(head).flatMap(([rule, files]) =>
    files.filter((file) => !exists(file)).map((file) => ({ rule, file })),
  )
}

/** How many `eslint-disable` comments in `text` name `rule`. */
export function countDisables(text, rule) {
  return text
    .split('\n')
    .filter((line) => /eslint-disable/u.test(line) && line.split(/[\s,*]+/u).includes(rule)).length
}

/** The baseline at `base`, or null when `base` predates it. An unknown `base` throws. */
export function readBaselineAt(base, cwd = process.cwd()) {
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const commit = git('rev-parse', '--verify', '--end-of-options', `${base}^{commit}`).trim()

  if (git('ls-tree', '--name-only', commit, '--', BASELINE) === '') return null

  return JSON.parse(git('show', `${commit}:${BASELINE}`))
}

function sourceTexts() {
  const root = path.join(BACKEND, 'src')

  return readdirSync(root, { recursive: true })
    .filter((file) => file.endsWith('.ts'))
    .map((file) => readFileSync(path.join(root, file), 'utf8'))
}

function summary(head) {
  const texts = sourceTexts()
  const rows = Object.entries(head).map(([rule, files]) => {
    const disables = texts.reduce((sum, text) => sum + countDisables(text, rule), 0)

    return `| \`${rule}\` | ${files.length} | ${disables} |`
  })

  return [
    '### Route lint baseline',
    '',
    '| Rule | Files not migrated | `eslint-disable` comments |',
    '| --- | ---: | ---: |',
    ...rows,
    '',
  ].join('\n')
}

function main() {
  const base = process.argv[2]
  const head = JSON.parse(readFileSync(BASELINE, 'utf8'))
  const text = summary(head)

  console.log(text)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`)

  const added = base ? addedFiles(head, readBaselineAt(base)) : []
  const missing = missingFiles(head, (file) => existsSync(path.join(BACKEND, file)))

  for (const { rule, file } of added) {
    console.error(
      `${file} was added to the ${rule} baseline. The list only shrinks: fix the file instead. A renamed file needs the fix too.`,
    )
  }
  for (const { rule, file } of missing) {
    console.error(`${file} no longer exists. Remove it from the ${rule} list in ${BASELINE}.`)
  }
  if (added.length + missing.length > 0) process.exitCode = 1
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main()
