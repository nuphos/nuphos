import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const workflow = readFileSync(new URL('../.github/workflows/ios-ui.yml', import.meta.url), 'utf8')
const filter = workflow.match(
  /lane=\$\(jq -s --argjson lanes "\$LANES" '(.+)' "\$RUNNER_TEMP\/busy"\)/u,
)?.[1]
const pick = (busy) =>
  execFileSync('jq', ['-s', '--argjson', 'lanes', '6', filter], {
    encoding: 'utf8',
    input: busy.join('\n'),
  }).trim()

// A run took lane `PR % 6` (#5965) and waited there while other lanes sat idle.
test('an iOS UI run takes the least busy of six lanes', () => {
  assert.ok(filter, 'the lane pick in scope has moved')
  assert.equal(pick([]), '0')
  assert.equal(pick([0, 1, 3]), '2')
  assert.equal(pick([0, 1, 2, 3, 4, 5, 0, 2]), '1')
  assert.equal(pick([0, 1, 2, 3, 4, 5]), '0')
})

test('a run that runs the suite marks its lane in a step the next pick reads', () => {
  assert.match(workflow, /sed -nE 's\/\^Lane \(\[0-9\]\+\)\$\/\\1\/p'/u)
  assert.match(
    workflow,
    /- name: Lane \$\{\{ steps\.files\.outputs\.lane \}\}\n {8}if: steps\.files\.outputs\.run == 'true'/u,
  )
  assert.match(workflow, /group: ios-ui-shared-\$\{\{ needs\.scope\.outputs\.lane \}\}/u)
})
