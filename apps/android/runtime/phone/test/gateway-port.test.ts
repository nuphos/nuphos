import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Readable } from 'node:stream'
import { test } from 'node:test'

import { waitForGatewayPort } from '../phone-lib.ts'

// A stand-in for openab: runs `body` with the report pipe on fd 3, like phone.ts starts the gateway.
function fakeGateway(t: { after: (fn: () => void) => void }, body: string) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fake-openab-'))
  const script = path.join(dir, 'openab.cjs')
  writeFileSync(script, "const fs = require('node:fs')\n" + body)
  const child = spawn(process.execPath, [script], {
    env: { ...process.env, GATEWAY_LISTEN: '127.0.0.1:0', OPENAB_LISTEN_REPORT_FD: '3' },
    stdio: ['ignore', 'ignore', 'inherit', 'pipe'],
  })
  t.after(() => {
    child.kill('SIGKILL')
    rmSync(dir, { recursive: true, force: true })
  })
  return { child, report: child.stdio[3] as Readable }
}

const listenAndReport = `
const server = require('node:http').createServer((_, res) => res.end('gateway'))
server.listen(0, '127.0.0.1', () => {
  fs.writeSync(3, 'openab-listen 127.0.0.1:' + server.address().port + '\\n')
  fs.closeSync(3)
})
`

test('the launcher gets the port the gateway bound and reaches that gateway', async (t) => {
  const { child, report } = fakeGateway(t, listenAndReport)
  const port = await waitForGatewayPort(child, report)
  assert.ok(port > 0 && port < 65536)
  const body = await (await fetch('http://127.0.0.1:' + port + '/')).text()
  assert.equal(body, 'gateway')
})

test('a gateway that exits before reporting ends the start right away', async (t) => {
  const { child, report } = fakeGateway(t, 'process.exit(1)')
  const started = Date.now()
  await assert.rejects(waitForGatewayPort(child, report), /stopped before it was ready/)
  assert.ok(Date.now() - started < 5000)
})

test('a gateway that never reports times out', async (t) => {
  const { child, report } = fakeGateway(t, 'setInterval(() => {}, 1000)')
  await assert.rejects(waitForGatewayPort(child, report, 300), /did not report its port in time/)
})

test('an older gateway that ignores the report pipe times out instead of guessing a port', async (t) => {
  const { child, report } = fakeGateway(
    t,
    "require('node:http').createServer(() => {}).listen(0, '127.0.0.1')",
  )
  await assert.rejects(waitForGatewayPort(child, report, 300), /did not report its port in time/)
})

for (const [name, line] of [
  ['a non-loopback address', 'openab-listen 0.0.0.0:8080\\n'],
  ['port 0', 'openab-listen 127.0.0.1:0\\n'],
  ['a port above 65535', 'openab-listen 127.0.0.1:70000\\n'],
  ['two lines', 'openab-listen 127.0.0.1:8080\\nopenab-listen 127.0.0.1:8081\\n'],
  ['an unknown format', 'listening on 8080\\n'],
  ['an oversized report', 'x'.repeat(100)],
  ['a line without its newline', 'openab-listen 127.0.0.1:8080'],
]) {
  test('a report with ' + name + ' is rejected', async (t) => {
    const { child, report } = fakeGateway(
      t,
      `fs.writeSync(3, '${line}'); fs.closeSync(3); setInterval(() => {}, 1000)`,
    )
    await assert.rejects(waitForGatewayPort(child, report, 2000), /unexpected address/)
  })
}
