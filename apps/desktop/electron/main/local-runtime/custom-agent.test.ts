import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  parseCustomAgent,
  readCustomAgent,
  saveCustomAgent,
  withCustomAgentLaunch,
  withCustomAgentStatus,
} from './custom-agent.ts'

import type { RuntimeProcess } from './controller-types.ts'

const dir = () => mkdtempSync(path.join(tmpdir(), 'custom-agent-'))
const program = path.join(dir(), 'my-agent')

writeFileSync(program, '#!/bin/sh\n')
chmodSync(program, 0o755)

test('a custom agent needs an absolute command, string arguments and named env', () => {
  assert.deepEqual(parseCustomAgent({ command: program }), { command: program, args: [], env: {} })
  assert.throws(() => parseCustomAgent({ command: 'my-agent' }), /absolute path/)
  assert.throws(() => parseCustomAgent({ command: program, args: [1] }), /Arguments/)
  assert.throws(
    () => parseCustomAgent({ command: program, env: { 'BAD NAME': 'x' } }),
    /Environment/,
  )
  for (const value of [
    { command: `${program}\0x` },
    { command: program, args: ['a\0b'] },
    { command: program, env: { MY_KEY: 'a\0b' } },
  ])
    assert.throws(() => parseCustomAgent(value), /null character/)
})

test('saving keeps the owner’s env in a file only the owner can read, and null removes it', () => {
  const home = dir()
  const value = { command: program, args: ['--acp'], env: { MY_KEY: 'secret' } }

  saveCustomAgent(home, value)
  assert.deepEqual(readCustomAgent(home), value)
  if (process.platform !== 'win32')
    assert.equal(statSync(path.join(home, 'custom-agent.json')).mode & 0o077, 0)
  saveCustomAgent(home, null)
  assert.equal(readCustomAgent(home), null)
  assert.equal(existsSync(path.join(home, 'custom-agent.json')), false)
  assert.throws(() => saveCustomAgent(home, { command: 'relative' }), /absolute path/)
})

test('the probe reports the saved program as installed and signed in, and nothing without one', async () => {
  const home = dir()
  const agentHome = path.join(home, 'custom-home')
  const probe = withCustomAgentStatus(() => Promise.resolve({ installed: false }))

  assert.deepEqual(await probe('custom', {}, agentHome), { installed: false })
  saveCustomAgent(home, { command: program, args: [], env: {} })
  assert.deepEqual(await probe('custom', {}, agentHome), {
    installed: true,
    path: program,
    loggedIn: true,
  })
  saveCustomAgent(home, { command: path.join(home, 'missing'), args: [], env: {} })
  assert.deepEqual(await probe('custom', {}, agentHome), { installed: false })
})

test('a custom launch hands the shim its arguments and env as values, and other agents nothing', async () => {
  const home = dir()
  const seen: Record<string, string>[] = []
  const process: RuntimeProcess = {
    start: (options) => {
      seen.push(options.secretEnv ?? {})

      return Promise.reject(new Error('stop'))
    },
    stop: () => Promise.resolve(),
    onExit: () => () => {},
  }
  const launch = withCustomAgentLaunch(process)
  const options = { agentHome: path.join(home, 'custom-home') } as Parameters<
    RuntimeProcess['start']
  >[0]

  // Any of these as a variable of its own would change openab or the shim's Node instead.
  const env = { MY_KEY: 'k', GATEWAY_LISTEN: '0.0.0.0:1', HOME: '/srv', NODE_OPTIONS: '--inspect' }

  saveCustomAgent(home, { command: program, args: ['--acp', 'a b'], env })
  await launch.start({ ...options, provider: 'custom' }).catch(() => {})
  await launch.start({ ...options, provider: 'codex' }).catch(() => {})
  assert.deepEqual(seen, [
    { NUPHOS_AGENT_ARGS: '["--acp","a b"]', NUPHOS_AGENT_ENV: JSON.stringify(env) },
    {},
  ])
})
