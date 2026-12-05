// The computer and the processes run-session-homes.ts sets up for its Tasks.
import { spawn } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Claude Code installed and signed in on the computer, as fixture-claude.mjs's sign-in leaves it. */
export const signedIn = (ownerId: string) => (home: string, agentHome: string) => {
  const bin = join(home, '.local', 'bin')
  const config = join(agentHome, 'users', ownerId, 'claude-home')

  mkdirSync(bin, { recursive: true })
  copyFileSync(join(import.meta.dirname, 'fixture-claude.mjs'), join(bin, 'claude'))
  chmodSync(join(bin, 'claude'), 0o755)
  mkdirSync(config, { recursive: true })
  writeFileSync(
    join(config, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'e2e', subscriptionType: 'max' } }),
  )
}

/** Codex as well, ahead of any installed where the suite runs, with the owner's login to link. */
export function withCodex(bundle: string, bin: string, prepare: ReturnType<typeof signedIn>) {
  const manifestPath = join(bundle, 'manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { adapters: object }

  // The fixture agent stands in for Codex too.
  cpSync(join(bundle, 'adapters', 'claude-code'), join(bundle, 'adapters', 'codex'), {
    recursive: true,
  })
  manifest.adapters = { ...manifest.adapters, codex: { entry: 'agent.mjs', version: 'e2e' } }
  writeFileSync(manifestPath, JSON.stringify(manifest))

  return {
    runtimeDir: bundle,
    env: { PATH: `${bin}:${process.env.PATH ?? ''}` },
    prepare: (home: string, agentHome: string) => {
      prepare(home, agentHome)
      mkdirSync(bin, { recursive: true })
      mkdirSync(join(home, '.codex'), { recursive: true })
      copyFileSync(join(import.meta.dirname, 'fixture-codex.mjs'), join(bin, 'codex'))
      chmodSync(join(bin, 'codex'), 0o755)
      writeFileSync(join(home, '.codex', 'auth.json'), '{"tokens":{"access_token":"e2e"}}')
    },
  }
}

const started: ReturnType<typeof spawn>[] = []

/** A process a turn left running in `home`, as a dev server or an agent's children. */
export function leftover(home: string) {
  const proc = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600_000)'], {
    env: { HOME: home, PATH: process.env.PATH ?? '' },
    detached: true,
    stdio: 'ignore',
  })

  proc.unref()
  started.push(proc)

  return proc
}

export const ended = (proc: ReturnType<typeof leftover>) =>
  proc.exitCode !== null || proc.signalCode !== null

/** Ends what the run left running, however it ended. */
export function stopLeftovers() {
  for (const proc of started) if (!ended(proc)) proc.kill()
}
