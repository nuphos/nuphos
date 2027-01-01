// `node --import` this before `--test`: each test file's process, and everything it starts, gets its
// own temp directory, which is removed when the process exits. A killed or interrupted run keeps it.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Node processes that a test starts with this import reuse the directory of the test file.
if (!process.env.NUPHOS_TEST_TMPDIR) {
  // Short, because Unix socket paths under it have a length limit.
  const dir = mkdtempSync(join(tmpdir(), 't-'))

  process.env.NUPHOS_TEST_TMPDIR = dir
  // eslint-disable-next-line sonarjs/publicly-writable-directories -- a mkdtemp directory only we can write
  process.env.TMPDIR = dir
  // The app keeps files beside its sign-in; a test must not write to the ones of this machine.
  process.env.NUPHOS_CLI_CONFIG = join(dir, 'cli.yaml')
  process.on('exit', () => {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch (error) {
      // Leftovers must not decide the test result.
      console.warn(`could not remove ${dir}: ${error.message}`)
    }
  })
}
