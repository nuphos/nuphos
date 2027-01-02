// Whether the merge queue may merge a pull request that changes files the iOS UI tests watch, from
// the jobs of the iOS UI runs its approval started on its head: JSON lines of {run, name, status,
// conclusion} on stdin. A run still going, failed, skipped or missing keeps it out of main.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const SCOPE = 'Approved iOS change'
const UI = 'iOS UI tests (simulator)'

/** `pass`, `fail`, or `wait` while an approval's run has not yet decided whether the suite runs. */
export function verdict(jobs) {
  // A matrix job's name carries its part: "iOS UI tests (simulator) (1)".
  const ui = jobs.filter((job) => job.name?.startsWith(UI))
  const scope = jobs.filter((job) => job.name === SCOPE)
  const passed = ui.find((job) => job.conclusion === 'success')

  if (passed) return { outcome: 'pass', reason: `The iOS UI tests passed in run ${passed.run}.` }
  const running = ui.find((job) => job.status !== 'completed')

  if (running) {
    return {
      outcome: 'fail',
      reason: `The iOS UI tests are still running in run ${running.run}. Queue it again once they pass.`,
    }
  }
  // Each run lists its suite job, skipped or not, soon after its scope job ends. A run with no jobs
  // yet, `{run}` alone, waits for an earlier run of its pull request to be cancelled.
  if (
    jobs.some((job) => !job.name) ||
    scope.some((job) => job.status !== 'completed') ||
    ui.length < scope.length
  )
    return {
      outcome: 'wait',
      reason: 'The approval has not decided yet whether the iOS UI tests run.',
    }
  const failed = ui.find((job) => job.conclusion !== 'skipped')

  if (failed)
    return {
      outcome: 'fail',
      reason: `The iOS UI tests ended ${failed.conclusion} in run ${failed.run}.`,
    }

  return { outcome: 'fail', reason: 'No approval ran the iOS UI tests on this head.' }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const jobs = readFileSync(0, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  const { outcome, reason } = verdict(jobs)

  console.log(reason)
  process.exit({ pass: 0, fail: 1, wait: 2 }[outcome])
}
