// The iOS UI tests a pull request's approval runs, as `-only-testing` identifiers: the smoke suites,
// which cover signing in, home, opening a chat, the composer and settings, and the suites whose
// files the pull request adds or changes. Each file holds one suite named after it. The nightly run
// on main runs them all. Reads the pull request's changed paths on stdin.
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const SMOKE = [
  'TwoFactorUITests',
  'EmptyPagesUITests',
  'TasksEveryPageUITests',
  'ChannelOpenUITests',
  'ChatComposerLayoutUITests',
  'FailedSendUITests',
  'AccountNavigationUITests',
]

/** The smoke suites and those of the changed `files` that `exists` still finds. */
export function prTests(files, exists) {
  const changed = files
    .filter((file) => exists(file))
    .map((file) => /^apps\/ios\/UITests\/(\w+)\.swift$/u.exec(file)?.[1])
    .filter(Boolean)

  return [...new Set([...SMOKE, ...changed])].map((suite) => `nuphos-iosUITests/${suite}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = readFileSync(0, 'utf8').split('\n').filter(Boolean)
  const root = new URL('../', import.meta.url)

  console.log(prTests(files, (file) => existsSync(new URL(file, root))).join(' '))
}
