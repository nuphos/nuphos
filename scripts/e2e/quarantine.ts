// Scenarios that fail now and then for a reason not fixed yet (#5695). A quarantined scenario
// still runs; when it fails, run.ts reports the failure as a warning and in the job summary,
// reloads the window and goes on with the next one, so the flake fails no pull request and
// ejects no merge group. Each entry names the open issue that tracks the fix; the fix removes it.
// A flaky node:test unit test gets the same with `{ todo: '<issue URL>' }`: it runs, and its
// failure is reported but fails nothing.
export const quarantine: Record<string, string> = {
  // 'a scenario name, as its PASS line prints it': 'https://github.com/nuphos/nuphos/issues/<n>',
}

/** The quarantined names no shard runs: an entry left behind by a rename or a removal. */
export function unknownQuarantined(names: Iterable<string>, list = quarantine) {
  const known = new Set(names)

  return Object.keys(list).filter((name) => !known.has(name))
}
