import assert from 'node:assert/strict'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

// npm's `dsh.cmd` on Windows passes DSH stdin, stdout and stderr and no other fd (#8144).
// The stand-in launcher does the same: a real `.cmd` there, `3>&-` elsewhere.
test('the sign-in result comes back through a launcher that only passes standard streams', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos dsh launch '))
  const plugin = new URL('../image/dsh-sign-in.mjs', import.meta.url).href
  const script = join(dir, 'dsh.mjs')
  await writeFile(
    script,
    `if (process.argv.includes('--profile')) {
  console.log('a line of DSH output that is not a frame')
  const { apply } = await import(${JSON.stringify(plugin)})
  apply({ credentials: { set: async () => {} } })
}
`,
  )
  const windows = process.platform === 'win32'
  const launcher = join(dir, windows ? 'dsh.cmd' : 'dsh')
  await writeFile(
    launcher,
    windows
      ? `@"${process.execPath}" "%~dp0dsh.mjs" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@" 3>&-\n`,
  )
  await chmod(launcher, 0o755)
  process.env.NUPHOS_AGENT_EXECUTABLE = launcher
  process.env.NUPHOS_AGENT_HOME = dir
  try {
    const { startSignIn } = await import('../image/dsh-login.mjs')
    const dsh = await startSignIn({ method: 'api-key' })
    try {
      dsh.write('sk-test')
      assert.deepEqual(await dsh.frames.next(), { type: 'done', phase: 'succeeded' })
    } finally {
      dsh.stop()
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})
