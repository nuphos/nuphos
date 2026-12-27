import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

/** A joined computer whose tunnel is refused with `status`: what the host does within a few redials. */
async function refusedHost(status: number) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cli-host-'))
  let dials = 0
  const server = createServer((request, response) => {
    if (request.url !== '/auth/devices/join') return void response.writeHead(404).end()
    response.writeHead(201, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ userId: 'u1', deviceId: 'd1', credential: 'nbx_1' }))
  })

  let secondDial!: () => void
  const redialed = new Promise<void>((resolve) => {
    secondDial = resolve
  })

  server.on('upgrade', (_request, socket) => {
    // A host that exits resets the connection.
    socket.on('error', () => socket.destroy())
    dials += 1
    if (dials === 2) secondDial()
    socket.end(`HTTP/1.1 ${String(status)} Refused\r\nContent-Length: 0\r\n\r\n`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  writeFileSync(path.join(dir, 'manifest.json'), '{"openab":"openab","adapters":{}}')
  writeFileSync(path.join(dir, 'openab'), '')
  const host = spawn(
    process.execPath,
    ['--experimental-strip-types', path.join(import.meta.dirname, 'cli-host.ts')],
    {
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        NUPHOS_AGENT_HOME: dir,
        NUPHOS_LOCAL_RUNTIME_DIR: dir,
        NUPHOS_API_URL: `http://127.0.0.1:${String((server.address() as { port: number }).port)}`,
        NUPHOS_JOIN_TOKEN: 'nbj_1',
      },
      stdio: 'ignore',
    },
  )
  const exit = once(host, 'exit')

  // A refused host shuts down before it exits and may redial meanwhile, so only its exit counts.
  await (status === 401
    ? Promise.race([exit, sleep(20_000, undefined, { ref: false })])
    : Promise.race([exit, redialed]))
  const code = host.exitCode

  host.kill('SIGKILL')
  await exit
  server.close()
  rmSync(dir, { recursive: true, force: true })

  return code
}

test('a joined computer stops when its credential is refused', { timeout: 60_000 }, async () => {
  assert.equal(await refusedHost(401), 78)
})

test('a joined computer keeps dialing through another failure', { timeout: 60_000 }, async () => {
  assert.equal(await refusedHost(500), null)
})
