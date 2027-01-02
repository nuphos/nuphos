// The iOS UI tests a pull request's approval runs: the smoke suites (sign-in, home, a chat, the
// composer, settings) and the suites of the test files it adds or changes, each named for its file.
// Reads the changed paths on stdin and prints `-only-testing` identifiers; nightly runs them all,
// split into parts: `--skip <part> <parts>` prints the suites one part leaves to the others.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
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

/**
 * The suites part `part` (from 1) of `parts` skips, given each suite's number of tests: the largest
 * go first, each to the part with the fewest so far. A class this list misses runs in every part.
 */
export function otherParts(suites, part, parts) {
  const sizes = Array.from({ length: parts }, () => 0)

  return [...suites]
    .sort(([a, m], [b, n]) => n - m || a.localeCompare(b))
    .flatMap(([suite, count]) => {
      const to = sizes.indexOf(Math.min(...sizes))
      sizes[to] += count

      return to === part - 1 ? [] : [`nuphos-iosUITests/${suite}`]
    })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL('../', import.meta.url)

  if (process.argv[2] === '--skip') {
    const dir = new URL('apps/ios/UITests/', root)
    const suites = readdirSync(dir)
      .filter((file) => file.endsWith('UITests.swift'))
      .map((file) => [
        file.slice(0, -'.swift'.length),
        readFileSync(new URL(file, dir), 'utf8').match(/\bfunc test\w+\(/g)?.length ?? 0,
      ])

    console.log(otherParts(suites, Number(process.argv[3]), Number(process.argv[4])).join(' '))
  } else {
    const files = readFileSync(0, 'utf8').split('\n').filter(Boolean)

    console.log(prTests(files, (file) => existsSync(new URL(file, root))).join(' '))
  }
}
