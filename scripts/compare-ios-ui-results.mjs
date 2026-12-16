// Compares a pull request's iOS UI test results with main's latest nightly run, both as written by
// `xcrun xcresulttool get test-results tests`. A new failure is a test that fails on the pull
// request and passed on main, or that the pull request adds; only those fail it.
import { appendFileSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** Each test case's result, by its identifier (`Suite/testName()`). */
export function results(json) {
  const byTest = new Map()
  const walk = (node) => {
    if (node.nodeType === 'Test Case') byTest.set(node.nodeIdentifier ?? node.name, node.result)
    for (const child of node.children ?? []) walk(child)
  }

  for (const node of json.testNodes ?? []) walk(node)

  return byTest
}

/** The test functions (`testName`) a unified diff adds, whatever attributes precede `func`. */
export function addedTests(diff) {
  return new Set([...diff.matchAll(/^\+(?!\+\+).*\bfunc (test\w+)\(/gm)].map((match) => match[1]))
}

/** The test functions (`testName`) Swift sources define. */
export function definedTests(source) {
  return new Set([...source.matchAll(/\bfunc (test\w+)\(/g)].map((match) => match[1]))
}

/** Main's results of only the suites a run of some (`tests`, `-only-testing` identifiers) ran. */
export function selected(main, tests) {
  const suites = new Set(tests.split(' ').map((test) => test.split('/')[1]))

  return new Map([...main].filter(([test]) => suites.has(test.split('/')[0])))
}

const testName = (test) => test.split('/').at(-1).replace(/\(\)$/, '')

/** `added`: tests the pull request's own diff adds. `defined`: tests its checkout has, if known. */
export function compare(branch, main, added = new Set(), defined) {
  const newFailures = []
  const stillFailing = []
  const fixed = []
  const notOnMain = []

  for (const [test, result] of branch) {
    const before = main.get(test)

    if (result === 'Passed' && before === 'Failed') fixed.push(test)
    if (result !== 'Failed') continue
    if (before === 'Failed') stillFailing.push(test)
    // Main has no such test: the branch's if it adds it, else taken from main after the nightly.
    else if (before === undefined && !added.has(testName(test))) notOnMain.push(test)
    else newFailures.push(test)
  }
  // Fewer tests than main means the run stopped partway, as when the app crashes: a test that
  // passed on main and never ran here counts as failing. A renamed test keeps the count, and a test
  // added to main after this checkout's merge ref is not in it.
  if (branch.size < main.size) {
    for (const [test, before] of main)
      if (before === 'Passed' && !branch.has(test) && (!defined || defined.has(testName(test))))
        newFailures.push(`${test} (did not run)`)
  }

  return {
    newFailures: newFailures.sort(),
    stillFailing: stillFailing.sort(),
    fixed: fixed.sort(),
    notOnMain: notOnMain.sort(),
  }
}

export function summary({ newFailures, stillFailing, fixed, notOnMain = [] }, total) {
  const list = (title, tests) =>
    tests.length
      ? [`**${title} (${tests.length})**`, ...tests.map((test) => `- \`${test}\``), '']
      : []

  const verdict = newFailures.length ? `${newFailures.length} new failures.` : 'No new failures.'

  return [
    `${total} tests ran. ${verdict}`,
    '',
    ...list('New failures: passed on main', newFailures),
    ...list('Also failing on main', stillFailing),
    ...list('Fixed: failing on main, passing here', fixed),
    ...list("Failing, not in main's nightly yet and not added here", notOnMain),
  ].join('\n')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [branchFile, mainFile] = process.argv.slice(2)
  const branch = results(JSON.parse(readFileSync(branchFile, 'utf8')))
  const nightly = results(JSON.parse(readFileSync(mainFile, 'utf8')))
  // A pull request runs some suites, so main's other tests did not run here on purpose.
  const main = process.env.TESTS ? selected(nightly, process.env.TESTS) : nightly
  // The pull request's own diff: a test it took from main is not in it.
  const added = addedTests(readFileSync(process.env.PR_DIFF, 'utf8'))
  const tests = new URL('../apps/ios/UITests/', import.meta.url)
  const defined = definedTests(
    readdirSync(tests, { recursive: true })
      .filter((file) => file.endsWith('.swift'))
      .map((file) => readFileSync(new URL(file, tests), 'utf8'))
      .join('\n'),
  )
  const outcome = compare(branch, main, added, defined)
  const text = summary(outcome, branch.size)

  console.log(text)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`)
  // No results at all means the tests never ran, which must not pass as "no new failures".
  if (branch.size === 0 || outcome.newFailures.length > 0) process.exit(1)
}
