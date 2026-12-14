import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

// phone.ts needs its dependencies (bun install). The runtime workflow installs them; a job that
// runs these tests without them skips this one.
const ws = await import('ws').catch(() => undefined)

const phone = fileURLToPath(new URL('../phone.ts', import.meta.url))

// phone.ts sweeps every process of its uid that init adopted, which on a CI runner can include the
// runner itself. The preload shows phone.ts only its own process tree in /proc.
const onlyOwnTree = `
import fs from 'node:fs'
const readdirSync = fs.readdirSync
fs.readdirSync = function (dir, ...rest) {
  const names = readdirSync.call(fs, dir, ...rest)
  if (dir !== '/proc') return names
  const parent = new Map()
  for (const name of names) {
    if (!/^\\d+$/.test(name)) continue
    try {
      const stat = fs.readFileSync('/proc/' + name + '/stat', 'utf8')
      parent.set(Number(name), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]))
    } catch {}
  }
  const own = (pid) => {
    for (let p = pid, n = 0; p > 1 && n < 64; p = parent.get(p) ?? 0, n++) if (p === process.pid) return true
    return false
  }
  return names.filter((name) => !/^\\d+$/.test(name) || own(Number(name)))
}
`

// openab: binds the address it is given and reports it on the report descriptor.
const fakeOpenab = `#!${process.execPath}
const fs = require('node:fs')
const [host, port] = process.env.GATEWAY_LISTEN.split(':')
const server = require('node:http').createServer((_, res) => res.end())
server.listen(Number(port), host, () => {
  const fd = Number(process.env.OPENAB_LISTEN_REPORT_FD)
  fs.writeSync(fd, 'openab-listen 127.0.0.1:' + server.address().port + '\\n')
  fs.closeSync(fd)
})
`

// A fresh install: Codex has never signed in, so \`codex login status\` fails.
const signedOutCodex = '#!/bin/sh\nexit 1\n'

test(
  'a fresh phone runtime reports a signed-out Codex in its inventory (#6621)',
  {
    skip:
      (process.platform !== 'linux' && 'phone.ts reads /proc') ||
      (!ws && 'the runtime dependencies are not installed'),
    timeout: 60000,
  },
  async (t) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'phone-status-'))
    const bin = path.join(dir, 'bin')
    const rt = path.join(dir, 'bundle', 'rt')
    const root = path.join(dir, 'files')
    for (const d of [bin, path.join(rt, 'adapters', 'codex'), root])
      mkdirSync(d, { recursive: true })
    writeFileSync(
      path.join(rt, 'manifest.json'),
      JSON.stringify({ adapters: { codex: { entry: 'index.mjs', version: '0' } } }),
    )
    writeFileSync(path.join(bin, 'libcodex.so'), signedOutCodex)
    writeFileSync(path.join(bin, 'libopenab.so'), fakeOpenab)
    for (const f of ['libcodex.so', 'libopenab.so']) chmodSync(path.join(bin, f), 0o755)
    const preload = path.join(dir, 'only-own-tree.mjs')
    writeFileSync(preload, onlyOwnTree)

    const backend = http.createServer((req, res) => {
      res.writeHead(req.method === 'PUT' && req.url === '/agent/devices' ? 200 : 404)
      res.end()
    })
    const tunnels = new ws!.WebSocketServer({ server: backend })
    const status = new Promise<any>((resolve) =>
      tunnels.on('connection', (socket) =>
        socket.on('message', (data) => {
          const frame = JSON.parse(String(data))
          if (frame.t === 'status') resolve(frame.status)
        }),
      ),
    )
    await new Promise<void>((resolve) => backend.listen(0, '127.0.0.1', resolve))
    const base = 'http://127.0.0.1:' + (backend.address() as { port: number }).port

    const child = spawn(
      process.execPath,
      ['--experimental-strip-types', '--import', preload, phone],
      {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          TMPDIR: os.tmpdir(),
          NATIVE_DIR: bin,
          BUNDLE_DIR: path.join(dir, 'bundle'),
        },
        stdio: ['pipe', 'pipe', 'inherit'],
      },
    )
    let output = ''
    child.stdout.on('data', (chunk) => (output += chunk))
    t.after(async () => {
      child.stdin.end()
      if (child.exitCode === null) await new Promise((resolve) => child.once('exit', resolve))
      tunnels.close()
      backend.close()
      rmSync(dir, { recursive: true, force: true })
    })
    child.stdin.write(
      JSON.stringify({ cmd: 'start', base, token: 'test', label: 'Test phone' }) + '\n',
    )

    const exited = new Promise<never>((_, reject) =>
      child.once('exit', (code) => reject(Error('phone.ts exited with ' + code + ':\n' + output))),
    )
    const reported = await Promise.race([status, exited])
    assert.deepEqual(reported.agentInventory, ['codex'])
    assert.equal(reported.agents.codex.cli.loggedIn, false)
  },
)
