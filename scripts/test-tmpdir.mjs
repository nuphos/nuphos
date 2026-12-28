// `node --import` this before `--test`: the run and everything it starts get one temp directory,
// which is removed at the end, so no test can leave files behind.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Test files run in child processes that load this too: only the runner makes the directory.
if (!process.env.NUPHOS_TEST_TMPDIR) {
  // Short, because Unix socket paths under it have a length limit.
  const dir = mkdtempSync(join(tmpdir(), 't-'))

  process.env.NUPHOS_TEST_TMPDIR = dir
  // eslint-disable-next-line sonarjs/publicly-writable-directories -- a mkdtemp directory only we can write
  process.env.TMPDIR = dir
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }))
}
