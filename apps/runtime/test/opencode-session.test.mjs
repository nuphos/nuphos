import assert from 'node:assert/strict'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import askPlugin from '../image/opencode-ask-plugin.mjs'
import {
  openCodeBuild,
  openCodeEvents,
  openCodeInitializeCache,
  openCodePermissions,
  openCodeRefusal,
  openCodeStatusRefusal,
  openCodeTurnEvent,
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

test("a session's retries and API errors are read from OpenCode events, and nothing else", () => {
  const retry = {
    type: 'session.status',
    properties: {
      sessionID: 's1',
      status: { type: 'retry', attempt: 2, message: ' Rate limited ' },
    },
  }

  assert.deepEqual(openCodeTurnEvent(retry, 's1'), {
    retry: { attempt: 2, message: 'Rate limited' },
  })
  assert.equal(openCodeTurnEvent(retry, 's2'), undefined)
  assert.equal(
    openCodeTurnEvent(
      { type: 'session.status', properties: { sessionID: 's1', status: { type: 'busy' } } },
      's1',
    ),
    undefined,
  )
  assert.deepEqual(
    openCodeTurnEvent(
      {
        type: 'session.error',
        properties: {
          sessionID: 's1',
          error: {
            name: 'APIError',
            data: { message: 'Bad gateway', statusCode: 502, isRetryable: true },
          },
        },
      },
      's1',
    ),
    { error: { name: 'APIError', message: 'Bad gateway', statusCode: 502 } },
  )
  assert.equal(openCodeTurnEvent({ type: 'server.connected', properties: {} }, 's1'), undefined)
  assert.equal(openCodeTurnEvent(undefined, 's1'), undefined)
})

test('OpenCode events are followed over loopback with authentication until stopped', async () => {
  const password = 'secret'
  let request
  const server = createServer((req, res) => {
    request = req
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: {"type":"server.connected","properties":{}}\n\n')
    res.write('data: {"type":"session.status",')
    setTimeout(
      () => res.write('"properties":{"sessionID":"s1","status":{"type":"busy"}}}\n\nnot json\n'),
      20,
    )
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const events = []
    const stop = openCodeEvents({ port: server.address().port, password }, '/work dir', (event) =>
      events.push(event.type),
    )
    while (events.length < 2) await new Promise((resolve) => setTimeout(resolve, 5))
    stop()

    assert.deepEqual(events, ['server.connected', 'session.status'])
    assert.equal(request.url, '/event?directory=%2Fwork%20dir')
    assert.equal(
      request.headers.authorization,
      `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`,
    )
  } finally {
    server.closeAllConnections()
    server.close()
  }
})

test('following OpenCode events ends when the stream closes or is refused', async () => {
  let refuse = false
  const server = createServer((req, res) => {
    if (refuse) {
      res.writeHead(503).end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end('data: {"type":"server.connected","properties":{}}\n\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const endpoint = { port: server.address().port, password: 'secret' }
  const follow = () =>
    new Promise((resolve) => {
      const events = []
      openCodeEvents(
        endpoint,
        '/work',
        (event) => events.push(event.type),
        () => resolve(events),
      )
    })
  try {
    assert.deepEqual(await follow(), ['server.connected'])
    refuse = true
    assert.deepEqual(await follow(), [])
    server.close()
    assert.deepEqual(await follow(), [])
  } finally {
    server.closeAllConnections()
    server.close()
  }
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

const added = (servers, config = {}) =>
  JSON.parse(
    openCodePermissions({ OPENCODE_CONFIG_CONTENT: JSON.stringify(config) }, '', servers)
      .OPENCODE_CONFIG_CONTENT,
  )

// What OpenCode holds once it has merged the person's rules with a session's, after the plugin.
const merged = async (theirs, explore) => {
  const config = {
    permission: { ...theirs, ...added(['team']).permission },
    ...(explore ? { agent: { explore: { permission: explore } } } : {}),
  }
  await (await askPlugin()).config(config)
  return config
}

// OpenCode applies the last rule whose pattern matches.
const applied = (permission, tool) =>
  Object.entries(permission).findLast(([key]) =>
    new RegExp(`^${key.replaceAll('*', '.*')}$`).test(tool),
  )?.[1]

test('OpenCode loads the plugin that orders the rules of the session', () => {
  const config = added(['team', 'nuphos-tools'], { plugin: ['theirs'] })

  assert.equal(config.plugin[0], 'theirs')
  assert.match(config.plugin[1], /^file:.*\/opencode-ask-plugin\.mjs$/)
  assert.equal(config.permission['team_**'], 'ask')
  assert.equal(config.permission['nuphos-tools_**'], undefined)
  assert.equal(added([]).plugin.length, 1)
})

test('what the person denies for the shell, edits or web fetches stays denied', async () => {
  for (const tool of ['bash', 'edit', 'webfetch']) {
    for (const theirs of [
      { [tool]: 'deny' },
      { '*': 'deny' },
      { '*': 'allow', [tool]: 'deny' },
      { [tool]: { '*': 'deny' } },
    ]) {
      const { permission } = await merged(theirs)
      const rule = applied(permission, tool)
      assert.equal(rule?.['*'] ?? rule, 'deny', `${tool}: ${JSON.stringify(theirs)}`)
    }
    for (const theirs of [
      {},
      { [tool]: 'allow' },
      { [tool]: 'allow', '*': 'allow' },
      { '*': 'allow', [tool]: 'allow' },
    ]) {
      const { permission } = await merged(theirs)
      assert.equal(applied(permission, tool), 'ask', `${tool}: ${JSON.stringify(theirs)}`)
    }
  }
  // A rule for some commands keeps its denials, and the other commands ask.
  const { permission } = await merged({ bash: { 'rm *': 'deny' } })
  assert.deepEqual(permission.bash, { '*': 'ask', 'rm *': 'deny' })
})

test('what the person denies for an MCP tool stays denied', async () => {
  for (const theirs of [
    { team_delete_thing: 'deny' },
    { 'team_*': 'deny' },
    { '*': 'deny' },
    { '*': 'allow', team_delete_thing: 'deny' },
    { '*_thing': 'deny' },
  ]) {
    const { permission } = await merged(theirs)
    assert.equal(applied(permission, 'team_delete_thing'), 'deny', JSON.stringify(theirs))
  }
})

test('an MCP tool the person allows, or says nothing about, asks', async () => {
  for (const theirs of [
    {},
    { '*': 'allow' },
    { team_delete_thing: 'allow' },
    { 'team_*': 'allow' },
    { 'team_*': 'deny', '*': 'allow' },
  ]) {
    const { permission } = await merged(theirs)
    assert.equal(applied(permission, 'team_delete_thing'), 'ask', JSON.stringify(theirs))
  }
})

test('the explore agent keeps denying MCP tools unless the person allows them', async () => {
  const explore = async (theirs, own) => (await merged(theirs, own)).agent?.explore.permission

  assert.deepEqual(await explore({}), { 'team_*': 'deny' })
  assert.deepEqual(await explore({ 'team_*': 'allow' }), { 'team_*': 'ask' })
  assert.deepEqual(await explore({}, { team_delete_thing: 'allow' }), {
    'team_*': 'deny',
    team_delete_thing: 'ask',
  })
  // A `*` of theirs already decides for `explore`, as it does without any server.
  assert.equal(await explore({ '*': 'allow' }), undefined)
})

test('OpenCode’s own install is bounded without changing the agent’s npm', async () => {
  const bound = { npm_config_fetch_retries: '0', npm_config_fetch_timeout: '30000' }
  // Every start: the one without servers holds the install lock the next one waits for.
  for (const servers of [[], ['team']]) {
    const { OPENCODE_CONFIG_CONTENT: _, ...env } = openCodePermissions({}, '', servers)
    assert.deepEqual(env, bound)
  }
  const own = openCodePermissions({ npm_config_fetch_timeout: '600000' }, '', ['team'])
  assert.deepEqual(Object.keys(own), ['OPENCODE_CONFIG_CONTENT'])

  const hooks = await (await import('../image/opencode-ask-plugin.mjs')).default()
  const shell = async (theirs) => {
    const output = { env: {} }
    const before = { ...process.env }
    Object.assign(process.env, theirs)
    try {
      await hooks['shell.env']({}, output)
    } finally {
      process.env = before
    }
    return output.env
  }
  assert.deepEqual(await shell(bound), {
    npm_config_fetch_retries: '',
    npm_config_fetch_timeout: '',
  })
  assert.deepEqual(await shell({ npm_config_fetch_timeout: '600000' }), {})
})
