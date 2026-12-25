import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

process.env.E2E_ARTIFACTS = mkdtempSync(join(tmpdir(), 'nuphos-e2e-ports-'))
const { freePorts, logPath, spawn } = await import('./processes.ts')

// #4394: a stack's ports are closed before they are bound, so a later call must not hand one out again.
test('separate freePorts calls never hand out the same port', async () => {
  const ports = [...(await freePorts(3000)), ...(await freePorts(3000)), ...(await freePorts(3000))]

  assert.equal(new Set(ports).size, ports.length)
})

// #7756: the log closed with stdout, so later stderr was lost or threw "write after end".
test('a child’s log keeps what it writes to stderr after closing stdout', async () => {
  const child = spawn('late-stderr', ['sh', '-c', 'exec 1>&-; sleep 0.3; echo late >&2'])

  await once(child, 'close')
  await sleep(100)

  assert.equal(readFileSync(logPath('late-stderr'), 'utf8'), 'late\n')
})
