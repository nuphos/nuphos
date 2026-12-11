import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { startGateway } from '../phone-lib.ts'

// A stand-in for openab. It binds GATEWAY_LISTEN after a short delay, like a gateway that is
// still starting. If the bind fails it keeps running, as openab does without a report
// descriptor. With OPENAB_LISTEN_REPORT_FD it reports the address it bound and closes the pipe.
const fakeOpenab = `
const fs = require('node:fs')
const [host, port] = process.env.GATEWAY_LISTEN.split(':')
const fd = Number(process.env.OPENAB_LISTEN_REPORT_FD)
const server = require('node:http').createServer((_, res) => res.end('gateway'))
server.on('error', () => setInterval(() => {}, 1000))
setTimeout(() => {
  server.listen(Number(port), host, () => {
    fs.writeSync(fd, 'openab-listen 127.0.0.1:' + server.address().port + '\\n')
    fs.closeSync(fd)
  })
}, 300)
`

test('the port the launcher connects to belongs to the gateway it started', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fake-openab-'))
  const script = path.join(dir, 'openab.cjs')
  writeFileSync(script, fakeOpenab)
  // Another local listener that appears on the port the gateway is configured with, before the
  // gateway binds it.
  const other = http.createServer((_, res) => res.end('not the gateway'))
  const children: ReturnType<typeof spawn>[] = []
  t.after(() => {
    for (const child of children) child.kill('SIGKILL')
    other.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const { port } = await startGateway((listenPort) => {
    other.listen(listenPort, '127.0.0.1')
    const child = spawn(process.execPath, [script], {
      env: { ...process.env, GATEWAY_LISTEN: '127.0.0.1:' + listenPort, OPENAB_LISTEN_REPORT_FD: '3' },
      stdio: ['ignore', 'ignore', 'inherit', 'pipe'],
    })
    children.push(child)
    return child
  })

  const body = await (await fetch('http://127.0.0.1:' + port + '/')).text()
  assert.equal(body, 'gateway')
})
