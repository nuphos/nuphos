import assert from 'node:assert/strict'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  openCodeBuild,
  openCodeInitializeCache,
  openCodeRefusal,
  openCodeStatusRefusal,
} from '../image/opencode-session.mjs'

test('a free-tier retry for the requested session returns its message', () => {
  const status = {
    ses_a: { type: 'retry', message: 'Free usage exceeded', action: { reason: 'free_tier_limit' } },
  }

  assert.equal(openCodeStatusRefusal(status, 'ses_a'), 'Free usage exceeded')
  assert.equal(openCodeStatusRefusal(status, 'ses_b'), undefined)
  assert.equal(
    openCodeStatusRefusal(
      { ses_a: { type: 'retry', message: 'Free usage limit reached' } },
      'ses_a',
    ),
    'Free usage limit reached',
  )
})

test('status is read over loopback with authentication and scoped to the session', async () => {
  const server = createServer((request, response) => {
    assert.equal(request.url, '/session/status?directory=%2Ftmp%2Fproject')
    assert.equal(
      request.headers.authorization,
      `Basic ${Buffer.from('opencode:secret').toString('base64')}`,
    )
    response.setHeader('content-type', 'application/json')
    response.end(
      JSON.stringify({
        ses_a: {
          type: 'retry',
          message: 'Free usage exceeded',
          action: { reason: 'free_tier_limit' },
        },
      }),
    )
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const endpoint = { port: server.address().port, password: 'secret' }

    assert.equal(await openCodeRefusal(endpoint, 'ses_a', '/tmp/project'), 'Free usage exceeded')
    assert.equal(await openCodeRefusal(endpoint, 'ses_b', '/tmp/project'), undefined)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('other statuses, retry reasons and malformed responses do not end a turn', () => {
  for (const status of [
    null,
    {},
    {
      ses_a: {
        type: 'busy',
        message: 'Free usage exceeded',
        action: { reason: 'free_tier_limit' },
      },
    },
    { ses_a: { type: 'retry', message: 'Temporary failure', action: { reason: 'network_error' } } },
    { ses_a: { type: 'retry', action: { reason: 'free_tier_limit' } } },
  ])
    assert.equal(openCodeStatusRefusal(status, 'ses_a'), undefined)
})

test('the build names the executable PATH resolves to, and changes when it is replaced', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-opencode-build-'))
  try {
    const executable = join(dir, 'opencode')
    await writeFile(executable, '#!/bin/sh\n')
    await chmod(executable, 0o755)
    const before = openCodeBuild('opencode', { PATH: `/nonexistent:${dir}` })

    assert.match(before, /opencode:/)
    assert.equal(openCodeBuild(executable, {}), before)
    assert.equal(openCodeBuild('opencode', { PATH: '/nonexistent' }), undefined)
    await writeFile(executable, '#!/bin/sh\necho upgraded\n')
    assert.notEqual(openCodeBuild('opencode', { PATH: dir }), before)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a kept initialize answer is read back only for the same build and request', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nuphos-opencode-cache-'))
  try {
    const params = { protocolVersion: 1, clientCapabilities: { terminal: false } }
    const result = { protocolVersion: 1, agentInfo: { name: 'OpenCode', version: '1.0.0' } }
    const cache = openCodeInitializeCache(home, 'build-1')

    assert.equal(cache.has(), false)
    cache.write(params, result)
    assert.equal(cache.has(), true)
    assert.deepEqual(openCodeInitializeCache(home, 'build-1').read(params), result)
    assert.equal(cache.read({ protocolVersion: 1 }), undefined)
    assert.equal(openCodeInitializeCache(home, 'build-2').has(), false)
    assert.equal(openCodeInitializeCache(home, undefined), undefined)
    // A home it cannot write to only leaves the answer unkept.
    openCodeInitializeCache(join(home, 'missing', '\0'), 'build-1').write(params, result)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
