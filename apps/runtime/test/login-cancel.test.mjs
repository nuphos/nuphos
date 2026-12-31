import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// OpenAB starts a sign-in command in a process group of its own and, on cancel, a superseding
// sign-in or a lost connection, SIGKILLs that group, so no handler in the script runs.
for (const name of ['antigravity', 'codebuddy', 'copilot', 'cursor', 'grok', 'minimax']) {
  test(
    `${name}: a sign-in stopped the way OpenAB stops it leaves no CLI behind`,
    { skip: process.platform === 'win32' && 'no process groups on Windows' },
    async () => {
      const home = await mkdtemp(join(tmpdir(), `${name}-cancel-`))
      const executable = join(home, 'cli')
      const pidFile = join(home, 'cli.pid')
      let cli

      try {
        // Like the real CLIs, which wait on the user, it outlives its stdin.
        await writeFile(executable, `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 30\n`, {
          mode: 0o755,
        })
        const child = spawn(
          process.execPath,
          [fileURLToPath(new URL(`../image/${name}-login.mjs`, import.meta.url))],
          {
            env: { PATH: process.env.PATH, HOME: home, NUPHOS_AGENT_EXECUTABLE: executable },
            stdio: ['pipe', 'pipe', 'inherit'],
            detached: true,
          },
        )

        // These three ask a choice before they start the CLI.
        if (name === 'antigravity') child.stdin.write('google\n')
        if (name === 'codebuddy') child.stdin.write('internal\n')
        if (name === 'minimax') child.stdin.write('global\n')
        for (let wait = 0; wait < 100 && !cli; wait++) {
          await pause(50)
          cli = Number(await readFile(pidFile, 'utf8').catch(() => '')) || undefined
        }
        assert.ok(cli && alive(cli), 'the CLI never started')
        process.kill(-child.pid, 'SIGKILL')
        for (let wait = 0; wait < 40 && alive(cli); wait++) await pause(50)
        assert.ok(!alive(cli), 'the CLI outlived its sign-in')
      } finally {
        if (cli && alive(cli)) process.kill(cli, 'SIGKILL')
        await rm(home, { recursive: true, force: true })
      }
    },
  )
}
