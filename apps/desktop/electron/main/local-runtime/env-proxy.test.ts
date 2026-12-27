import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import type { AddressInfo } from 'node:net'

/** Starts the real host with only `env` set; what it asked the proxy to reach, and what it printed. */
async function joinThrough(env: (proxy: string) => Record<string, string>) {
  const reached: string[] = []
  const proxy = createServer((request, response) => {
    reached.push(request.url ?? '')
    response.writeHead(502).end()
  }).listen(0, '127.0.0.1')

  proxy.on('connect', (request, socket) => {
    reached.push(request.url ?? '')
    socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
  })
  await once(proxy, 'listening')
  const home = mkdtempSync(path.join(tmpdir(), 'env-proxy-'))

  try {
    const host = spawn(
      process.execPath,
      ['--experimental-strip-types', path.join(import.meta.dirname, 'cli-host.ts')],
      {
        env: {
          PATH: process.env.PATH,
          HOME: home,
          NUPHOS_AGENT_HOME: home,
          NUPHOS_LOCAL_RUNTIME_DIR: home,
          NUPHOS_JOIN_TOKEN: 'nbj_test',
          // `.invalid` never resolves, so only the proxy can be asked for it.
          NUPHOS_API_URL: 'https://backend.invalid',
          ...env(`http://127.0.0.1:${String((proxy.address() as AddressInfo).port)}`),
        },
        timeout: 30_000,
      },
    )
    let output = ''

    host.stdout.on('data', (chunk) => {
      output += String(chunk)
    })
    host.stderr.on('data', (chunk) => {
      output += String(chunk)
    })
    await once(host, 'close')

    return { reached, output }
  } finally {
    proxy.close()
    rmSync(home, { recursive: true, force: true })
  }
}

const cases: [string, (proxy: string) => Record<string, string>, string[]][] = [
  ['HTTPS_PROXY alone', (proxy) => ({ HTTPS_PROXY: proxy }), ['backend.invalid:443']],
  [
    'ALL_PROXY, when HTTPS_PROXY has no scheme',
    (proxy) => ({ ALL_PROXY: proxy, HTTPS_PROXY: 'proxy.example.com:3128' }),
    ['backend.invalid:443'],
  ],
  [
    'no proxy for a host in NO_PROXY',
    (proxy) => ({ HTTPS_PROXY: proxy, NO_PROXY: 'backend.invalid' }),
    [],
  ],
  ['no proxy with NO_PROXY=*', (proxy) => ({ HTTPS_PROXY: proxy, NO_PROXY: '*' }), []],
  [
    'no proxy with * in a NO_PROXY list',
    (proxy) => ({ HTTPS_PROXY: proxy, NO_PROXY: 'example.com, *' }),
    [],
  ],
  [
    'no proxy for a host in NO_PROXY, when no_proxy is empty',
    (proxy) => ({ HTTPS_PROXY: proxy, no_proxy: '', NO_PROXY: 'backend.invalid' }),
    [],
  ],
  [
    'ALL_PROXY before all_proxy',
    (proxy) => ({ ALL_PROXY: proxy, all_proxy: 'http://proxy.invalid:3128' }),
    ['backend.invalid:443'],
  ],
  ['no proxy with HTTP_PROXY alone', (proxy) => ({ HTTP_PROXY: proxy }), []],
  [
    // The proxy stands in for the backend too: asked directly it sees a path, as a proxy a host.
    'no proxy for loopback, where its agents listen',
    (proxy) => ({ ALL_PROXY: proxy, NUPHOS_API_URL: proxy }),
    ['/auth/devices/join'],
  ],
  ['no proxy without a scheme', () => ({ HTTPS_PROXY: 'proxy.example.com:3128' }), []],
]

for (const [name, env, expected] of cases)
  test(`the host joins through ${name}`, { concurrency: true }, async () => {
    const { reached, output } = await joinThrough(env)

    assert.deepEqual([...new Set(reached)], expected, output)
  })
