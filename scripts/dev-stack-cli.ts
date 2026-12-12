#!/usr/bin/env bun

// `bun run dev:stop | dev:reset | dev:logs [service] | dev:ps | dev:login | dev:join <token> [backend-port]`
// for the shared dev stack, and `dev:instances [rm <name>]` for the launchers running on it.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'

import {
  COMPOSE,
  COMPOSE_DIR,
  COMPOSE_ENV,
  RESET_ARGS,
  STACK_USAGE,
  clearDevSignIn,
  hostBackendUrl,
  parseStackCommand,
  withEnv,
} from './dev-compose.ts'
import {
  formatKb,
  instanceDiskKb,
  otherLaunchers,
  processIsAlive,
  readInstances,
  removeInstance,
} from './dev-instance.ts'
import { acquireResetLock, resetMessage, runReset } from './dev-reset.ts'

function compose(args: string[]): number {
  return (
    spawnSync('docker', [...COMPOSE, ...args], { cwd: COMPOSE_DIR, stdio: 'inherit' }).status ?? 1
  )
}

async function confirmReset(): Promise<boolean> {
  if (!process.stdin.isTTY) return false
  const rl = createInterface({ input: process.stdin, output: process.stdout })

  try {
    const answer = await rl.question(
      'Delete the local dev database, buckets, and runtime data? [y/N] ',
    )

    return answer.trim().toLowerCase() === 'y'
  } finally {
    rl.close()
  }
}

const command = parseStackCommand(process.argv.slice(2))

if (command.kind === 'usage') {
  process.stderr.write(`${STACK_USAGE}\n`)
  process.exit(2)
}
const print = (line: string) => process.stdout.write(`${line}\n`)

if (command.kind === 'instances') {
  if (command.remove) {
    try {
      await removeInstance(command.remove, print)
      process.exit(0)
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      process.exit(1)
    }
  }
  const rows = readInstances().map((r) => [
    r.key,
    r.pid && processIsAlive(r.pid) ? `running ${String(r.pid)}` : 'stopped',
    String(r.backend ?? '-'),
    String(r.vite ?? '-'),
    String(r.cdp ?? '-'),
    formatKb(instanceDiskKb(r)),
    r.root,
  ])
  const table = [['NAME', 'STATE', 'BACKEND', 'VITE', 'CDP', 'DISK', 'WORKTREE'], ...rows]
  const widths = table[0]!.map((_, i) => Math.max(...table.map((row) => row[i]!.length)))

  for (const row of table)
    print(
      row
        .map((cell, i) => cell.padEnd(widths[i]!))
        .join('  ')
        .trimEnd(),
    )
  process.exit(0)
}

if (command.kind === 'run') {
  process.exit(compose(command.args))
}
if (command.kind === 'join') {
  const live = readInstances().filter((r) => r.pid && r.backend && processIsAlive(r.pid))
  const port = command.port ?? (live.length === 1 ? live[0]!.backend : null)

  if (!port) {
    process.stderr.write('Name the backend port: bun run dev:join <token> <backend-port>\n')
    process.exit(2)
  }
  // The runtime keeps this token in its environment; once joined it uses the credential it saved.
  writeFileSync(
    COMPOSE_ENV,
    withEnv(readFileSync(COMPOSE_ENV, 'utf8'), {
      NUPHOS_API_URL: hostBackendUrl(port),
      NUPHOS_JOIN_TOKEN: command.token,
    }),
    { mode: 0o600 },
  )
  process.exit(compose(['up', '-d', 'runtime']))
}
const result = await runReset({
  confirm: () => (command.confirmed ? Promise.resolve(true) : confirmReset()),
  acquire: () => acquireResetLock(),
  otherLaunchers,
  wipe: async () => {
    return compose(RESET_ARGS) === 0
  },
})

if (result.outcome === 'wiped' && clearDevSignIn())
  process.stdout.write('Cleared the dev Desktop sign-in.\n')
process.stdout.write(`${resetMessage(result)}\n`)
process.exit(result.outcome === 'wiped' ? 0 : 1)
