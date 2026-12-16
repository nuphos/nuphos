// The iOS UI tests a pull request's approval runs: the smoke suites (sign-in, home, a chat, the
// composer, settings) and the suites of the test files it adds or changes, each named after its file.
// Reads the changed paths on stdin and prints `-only-testing` identifiers; nightly runs them all.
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
