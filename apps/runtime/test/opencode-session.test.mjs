import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  offerOpenCodeServers,
  openCodeBuild,
  openCodeConfig,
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

const added = (servers, theirs, config = {}) =>
  JSON.parse(
    openCodePermissions(
      { OPENCODE_CONFIG_CONTENT: JSON.stringify(config) },
      '',
      servers,
      theirs && {
        permission: theirs.permission,
        agent: { explore: theirs.explore, plan: theirs.plan },
      },
    ).OPENCODE_CONFIG_CONTENT,
  )

// What OpenCode holds once it has merged the person's rules with a session's.
const merged = (permission, explore, plan) => {
  const content = added(['team'], {
    permission,
    explore: { permission: explore },
    plan: { permission: plan },
  })
  return {
    permission: { ...permission, ...content.permission },
    explore: { ...explore, ...content.agent?.explore?.permission },
    plan: { ...plan, ...content.agent?.plan?.permission },
  }
}

// An OpenCode wildcard: one ending in ` *` also matches without.
const matches = (wildcard, value) =>
  new RegExp(
    `^${wildcard
      .replaceAll('*', '.*')
      .replaceAll('?', '.')
      .replace(/ \.\*$/, '( .*)?')}$`,
  ).test(value)

// OpenCode applies the last rule whose permission and pattern both match, in ruleset order.
const applied = (rulesets, tool, argument = '') =>
  [rulesets]
    .flat()
    .flatMap((permission) => Object.entries(permission))
    .flatMap(([key, rule]) =>
      Object.entries(typeof rule === 'string' ? { '*': rule } : rule).map((entry) => [
        key,
        ...entry,
      ]),
    )
    .findLast(([key, pattern]) => matches(key, tool) && matches(pattern, argument))?.[2]

test('a session with MCP servers asks for their tools only once the config was read', () => {
  for (const [theirs, asks] of [
    [{ permission: {} }, 'ask'],
    [undefined, undefined],
  ]) {
    const config = added(['team', 'nuphos-tools'], theirs, { plugin: ['theirs'] })

    assert.deepEqual(config.plugin, ['theirs'])
    assert.equal(config.permission['team_**'], asks)
    assert.equal(config.permission['nuphos-tools_**'], undefined)
    assert.equal(config.permission['nuphos-tools_*'], 'ask')
    assert.equal(config.permission.bash, 'ask')
  }
})

test('what the person denies for an MCP tool stays denied', () => {
  for (const theirs of [
    { team_delete_thing: 'deny' },
    { 'team_*': 'deny' },
    { '*': 'deny' },
    { '*': 'allow', team_delete_thing: 'deny' },
    { '*_thing': 'deny' },
    { read: 'allow', '*': 'deny' },
    { 'team*': 'deny' },
    { '**': 'deny' },
  ]) {
    const { permission } = merged(theirs)
    assert.equal(applied(permission, 'team_delete_thing'), 'deny', JSON.stringify(theirs))
  }
})

test('an MCP tool the person allows, or says nothing about, asks', () => {
  for (const theirs of [
    {},
    { '*': 'allow' },
    { team_delete_thing: 'allow' },
    { 'team_*': 'allow' },
    { 'team_*': 'deny', '*': 'allow' },
    { '*': 'deny', team_delete_thing: 'allow' },
    { 'team*': 'allow' },
    { 'tea*': 'allow' },
    { 't?am_delete_thing': 'allow' },
    { '*_thing': 'allow' },
    { '**': 'allow' },
    { '*': 'deny', 'team*': 'allow' },
  ]) {
    const { permission } = merged(theirs)
    assert.equal(applied(permission, 'team_delete_thing'), 'ask', JSON.stringify(theirs))
  }
})

test('rules that name no server tool decide as they did before the servers', () => {
  for (const theirs of [
    { '*': 'allow' },
    { read: 'allow', '*': 'deny' },
    { bash: 'allow', '*': 'deny' },
    { '*': 'deny', read: 'allow' },
    { 'b*': 'allow', 'nuphos-tools_x': 'deny' },
    { '**': 'allow' },
  ]) {
    // Without a server there is nothing to write again.
    const before = { ...theirs, ...added([], { permission: theirs }).permission }
    const after = merged(theirs).permission
    for (const tool of ['read', 'bash', 'edit', 'nuphos-tools_x', 'nuphos-tools_memory_get'])
      assert.equal(applied(after, tool), applied(before, tool), `${tool} ${JSON.stringify(theirs)}`)
  }
})

test('what the person denies for the shell, edits or web fetches stays denied', () => {
  for (const tool of ['bash', 'shell', 'edit', 'webfetch']) {
    for (const theirs of [
      { [tool]: 'deny' },
      { [tool]: { '*': 'deny' } },
      { '*': 'deny' },
      { '*': 'allow', [tool]: 'deny' },
      { [tool]: 'allow', '*': 'deny' },
      { [`${tool[0]}*`]: 'allow', [`${tool} *`]: 'deny' },
    ])
      assert.equal(applied(merged(theirs).permission, tool), 'deny', JSON.stringify(theirs))
    for (const theirs of [
      {},
      { [tool]: 'allow' },
      { '*': 'allow' },
      { '*': 'deny', [tool]: 'allow' },
      { [tool]: 'deny', '*': 'allow' },
      { [tool]: 'deny', [`${tool[0]}*`]: 'allow' },
      { [`${tool} *`]: 'ask', '?*': 'allow' },
    ])
      assert.equal(applied(merged(theirs).permission, tool), 'ask', JSON.stringify(theirs))
  }
  const { permission } = merged({ bash: { 'rm *': 'deny' } })
  assert.equal(applied(permission, 'bash', 'rm -r made-up'), 'deny')
  assert.equal(applied(permission, 'bash', 'ls'), 'ask')
})

test('a wildcard of the person’s that allows the shell, edits or web fetches still asks', () => {
  for (const theirs of [
    { 'bas*': 'allow' },
    { 'b*': 'allow' },
    { '?ash': 'allow' },
    { '*sh': 'allow' },
    { '**': 'allow' },
    { 'web*': 'allow', 'e*': 'allow' },
    { '*': 'allow', 'b*': 'allow' },
    { bash: 'ask', 'b*': 'allow' },
  ]) {
    const { permission } = merged(theirs)
    for (const tool of ['bash', 'edit', 'webfetch'])
      assert.equal(applied(permission, tool), 'ask', `${tool} ${JSON.stringify(theirs)}`)
  }
})

test('the explore and plan agents keep denying edits unless the person allows them', () => {
  // What OpenCode's own agents say before it reads the person's rules.
  const builtIn = {
    explore: { '*': 'deny', bash: 'allow' },
    plan: { '*': 'allow', edit: { '*': 'deny', '.opencode/plans/*.md': 'allow' } },
  }
  const edit = (name, theirs, own, path = 'notes.txt') => {
    const config = merged(
      theirs,
      name === 'explore' ? own : undefined,
      name === 'plan' ? own : undefined,
    )
    return applied([builtIn[name], config.permission, config[name]], 'edit', path)
  }
  const plan = '.opencode/plans/made-up.md'

  for (const name of ['explore', 'plan']) {
    assert.equal(edit(name, {}), 'deny', name)
    assert.equal(edit(name, { edit: 'deny' }), 'deny', name)
    assert.equal(edit(name, { '*': 'deny' }), 'deny', name)
    assert.equal(edit(name, { edit: 'allow' }), 'ask', name)
    assert.equal(edit(name, { '*': 'allow' }), 'ask', name)
    assert.equal(edit(name, { edit: 'allow' }, { edit: 'deny' }), 'deny', name)
    // An agent's own `allow` is read last, as before.
    assert.equal(edit(name, {}, { edit: 'allow' }), 'allow', name)
  }
  assert.equal(edit('plan', {}, undefined, plan), 'ask')
  assert.equal(edit('plan', { edit: 'deny' }, undefined, plan), 'deny')
})

test('the explore agent keeps denying MCP tools unless the person allows them', () => {
  // `explore` denies `*` itself, reads the person's global rules, then its own.
  const explore = (theirs, own) => {
    const config = merged(theirs, own)
    return (tool) => applied([{ '*': 'deny' }, config.permission, config.explore], tool)
  }

  assert.equal(explore({})('team_read'), 'deny')
  assert.equal(explore({ 'team_*': 'allow' })('team_read'), 'ask')
  assert.equal(explore({ team_read: 'deny' })('team_read'), 'deny')
  assert.equal(explore({}, { team_read: 'allow' })('team_read'), 'ask')
  assert.equal(explore({}, { 'team_*': 'allow' })('team_read'), 'ask')
  assert.equal(explore({ team_read: 'allow' }, { 'team_*': 'deny' })('team_read'), 'deny')
  assert.equal(explore({}, { team_read: 'allow', 'team_*': 'deny' })('team_read'), 'deny')
  assert.equal(explore({ 'team*': 'allow' })('team_read'), 'ask')
  assert.equal(explore({ team_read: 'allow' })('team_read'), 'ask')
  // A `*` of theirs already decides for `explore`, as it does without any server.
  assert.equal(merged({ '*': 'allow' }).explore['team_* *'], undefined)
  assert.equal(explore({ '*': 'allow' }, { team_read: 'allow' })('team_read'), 'ask')
  assert.equal(explore({}, { '*': 'allow' })('read'), 'allow')
})

// Stands in for OpenCode: `debug config` hides these values, `debug agent` shows them.
const FAKE_OPENCODE = `#!${process.execPath}
const [command] = process.argv.slice(3)
if (process.argv.at(-1) !== '--pure') process.exit(1)
// Leaves a lock behind, as OpenCode does when it exits during an install.
const { appendFileSync, writeFileSync } = require('node:fs')
writeFileSync(process.env.XDG_STATE_HOME + '/lock', '', { flag: 'wx' })
appendFileSync('state-folders', process.env.XDG_STATE_HOME + '\\n')
if (command === 'config')
  console.log(JSON.stringify({
    permission: { team_get_token: '***', read: { '~/secrets/**': '***', '*key*': '***' } },
  }))
else
  console.log(JSON.stringify({
    permission: [
      { permission: 'read', pattern: '*', action: 'allow' },
      { permission: 'team_get_token', pattern: '*', action: 'allow' },
      { permission: 'read', pattern: '/home/made-up/secrets/**', action: 'ask' },
    ],
  }))
`

test('OpenCode’s config is read with the values it hides, and not at all if it fails', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-opencode-config-'))
  try {
    const executable = join(dir, 'opencode')
    await writeFile(executable, FAKE_OPENCODE)
    await chmod(executable, 0o755)

    const env = { HOME: '/home/made-up', XDG_STATE_HOME: join(dir, 'state') }
    assert.deepEqual(await openCodeConfig(executable, env, dir), {
      // A hidden value with no rule to show it is denied.
      permission: { team_get_token: 'allow', read: { '~/secrets/**': 'ask', '*key*': 'deny' } },
      agent: { explore: { permission: {} }, plan: { permission: {} } },
    })
    // Each read had a state folder of its own, which is gone afterwards.
    const folders = (await readFile(join(dir, 'state-folders'), 'utf8')).trim().split('\n')
    assert.equal(new Set([env.XDG_STATE_HOME, ...folders]).size, 3)
    for (const folder of folders) await assert.rejects(stat(folder), { code: 'ENOENT' })
    await writeFile(executable, '#!/bin/sh\nexit 1\n')
    assert.equal(await openCodeConfig(executable, {}, dir), undefined)
    assert.equal(await openCodeConfig(join(dir, 'missing'), {}, dir), undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('with the config unread, the person’s own rules decide for MCP tools', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-opencode-unread-'))
  try {
    // An OpenCode that does not report its config.
    const executable = join(dir, 'opencode')
    await writeFile(executable, '#!/bin/sh\necho "USAGE"\nexit 1\n')
    await chmod(executable, 0o755)
    const theirs = await openCodeConfig(executable, {}, dir)
    const { permission } = JSON.parse(
      openCodePermissions({}, 'aws,jira', ['team'], theirs).OPENCODE_CONFIG_CONTENT,
    )

    assert.equal(theirs, undefined)
    for (const person of [{ team_delete_thing: 'deny' }, { 'team_*': 'deny' }])
      assert.equal(applied([person, permission], 'team_delete_thing'), 'deny')
    assert.deepEqual(permission.skill, { aws: 'deny', jira: 'deny' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test(
  'on OpenCode 2.x, a plugin adds the MCP asks ahead of the person’s rules',
  { skip: process.platform === 'win32' && 'the fake OpenCode is a shell script' },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nuphos-opencode-2x-'))
    try {
      // 2.x refuses `--pure`.
      const executable = join(dir, 'opencode')
      await writeFile(
        executable,
        '#!/bin/sh\n[ "$1" = --version ] && echo "opencode v2.6.7" && exit 0\nexit 1\n',
      )
      await chmod(executable, 0o755)
      const theirs = await openCodeConfig(executable, {}, dir)
      const content = JSON.parse(
        openCodePermissions({}, '', ['team.tools'], theirs).OPENCODE_CONFIG_CONTENT,
      )
      assert.ok(content.plugin, "OpenCode 2.x gets no ask for the session's MCP servers")
      const [[url, options]] = content.plugin
      assert.equal(content.permission['team_tools_**'], undefined)

      const { default: plugin } = await import(new URL('index.mjs', `${url}/`).href)
      const builtIn = { action: '*', resource: '*', effect: 'allow' }
      const own = { action: 'team_tools_echo', resource: '*', effect: 'allow' }
      const agents = [{ id: 'custom', permissions: [builtIn, own] }]
      let beforeTool
      await plugin.setup({
        options,
        tool: { hook: async (_name, run) => void (beforeTool = run) },
        agent: {
          transform: async (change) =>
            change({
              list: () => agents,
              update: (id, edit) => edit(agents.find((agent) => agent.id === id)),
            }),
        },
      })
      await beforeTool()
      await beforeTool()
      assert.deepEqual(agents[0].permissions, [
        builtIn,
        { action: 'team_tools_*', resource: '*', effect: 'ask' },
        own,
      ])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
)

test('on OpenCode 2.x, the session’s MCP servers start together, and the first prompt waits for them', async () => {
  const slow = {
    name: 'slow',
    command: 'node',
    args: ['slow.mjs'],
    env: [{ name: 'KEY', value: 'x' }],
  }
  const url = 'https://mcp.test/mcp'
  const headers = [{ name: 'X-Team', value: 'a' }]
  const remote = { type: 'http', name: 'remote', url, headers }
  const own = { name: 'own', command: 'theirs', args: [], env: [] }
  const servers = [slow, own, remote]
  const env = openCodePermissions(
    {},
    '',
    servers.map(({ name }) => name),
    { asksByPlugin: true },
  )
  const [[directory, options]] = JSON.parse(env.OPENCODE_CONFIG_CONTENT).plugin
  const { default: plugin } = await import(new URL('index.mjs', `${directory}/`).href)
  const withdraw = offerOpenCodeServers(env, servers)
  const known = new Map([['own', 'the person’s']])
  let status = 'pending'
  let beforePrompt
  await plugin.setup({
    options,
    tool: { hook: async () => {} },
    mcp: {
      transform: async (change) =>
        change({ get: (name) => known.get(name), set: (name, server) => known.set(name, server) }),
      list: async () => ({
        data: [
          { name: 'slow', status: { status } },
          // The person's own, in their opencode.json: it does not hold the prompt.
          { name: 'silent', status: { status: 'pending' } },
        ],
      }),
    },
    session: { hook: async (name, run) => name === 'prompt' && (beforePrompt = run) },
  })
  assert.equal(existsSync(options.servers), false, 'the plugin removes the file once read')
  withdraw()
  // As OpenCode writes a server ACP gives it: one that differs is connected again.
  assert.deepEqual(Object.fromEntries(known), {
    own: 'the person’s',
    slow: { type: 'local', command: ['node', 'slow.mjs'], environment: { KEY: 'x' } },
    remote: { type: 'remote', url, headers: { 'X-Team': 'a' }, oauth: false },
  })
  let released = false
  const prompt = beforePrompt().then(() => (released = true))
  await new Promise((resolve) => setTimeout(resolve, 150))
  assert.equal(released, false)
  status = 'connected'
  await Promise.race([prompt, new Promise((resolve) => setTimeout(resolve, 5000))])
  assert.equal(released, true)
})

test('on OpenCode 2.x, what the person denies for the shell, edits or web fetches stays denied', async () => {
  const content = JSON.parse(
    openCodePermissions({}, '', [], { asksByPlugin: true }).OPENCODE_CONFIG_CONTENT,
  )
  assert.ok(content.plugin, 'a session with no MCP servers needs the plugin too')
  const [[url, options]] = content.plugin
  const rule = (action, effect, resource = '*') => ({ action, resource, effect })
  // As OpenCode lists them: its own allow-all, the person's rules, the content's, an agent's own.
  const added = Object.entries(content.permission).flatMap(([action, value]) =>
    typeof value === 'string'
      ? [rule(action, value)]
      : Object.entries(value).map(([resource, effect]) => rule(action, effect, resource)),
  )
  const agent = (id, theirs, own = []) => ({
    id,
    permissions: [rule('*', 'allow'), ...theirs, ...added, ...own],
  })
  const agents = [
    agent('denied', [rule('shell', 'deny'), rule('edit', 'deny'), rule('webfetch', 'deny')]),
    agent('everything', [rule('*', 'deny')]),
    agent('commands', [rule('shell', 'allow'), rule('shell', 'deny', 'rm *')]),
    agent('except', [rule('shell', 'deny'), rule('shell', 'allow', 'ls')]),
    agent('open', [rule('shell', 'allow'), rule('edit', 'allow'), rule('webfetch', 'allow')]),
    agent('own', [rule('shell', 'deny')], [rule('shell', 'allow')]),
    // `**` is a pattern people write themselves.
    agent('twoStars', [rule('edit', 'deny', '**')]),
    agent('ownDeny', [], [rule('edit', 'deny', '**')]),
    agent('ownAllow', [], [rule('edit', 'allow', '**')]),
  ]
  const { default: plugin } = await import(new URL('index.mjs', `${url}/`).href)
  let beforeTool
  await plugin.setup({
    options,
    tool: { hook: async (_name, run) => void (beforeTool = run) },
    agent: {
      transform: async (change) =>
        change({
          list: () => agents,
          update: (id, edit) => edit(agents.find((found) => found.id === id)),
        }),
    },
  })
  await beforeTool()

  const covers = (pattern, value) => new RegExp(`^${pattern.replaceAll('*', '.*')}$`).test(value)
  const effect = (id, tool, resource) =>
    agents
      .find((found) => found.id === id)
      .permissions.findLast(
        (found) => covers(found.action, tool) && covers(found.resource, resource),
      ).effect
  for (const tool of ['shell', 'edit', 'webfetch']) {
    assert.equal(effect('denied', tool, 'x'), 'deny', tool)
    assert.equal(effect('everything', tool, 'x'), 'deny', tool)
    assert.equal(effect('open', tool, 'x'), 'ask', tool)
  }
  assert.equal(effect('commands', 'shell', 'rm x'), 'deny')
  assert.equal(effect('commands', 'shell', 'ls'), 'ask')
  assert.equal(effect('commands', 'edit', 'x'), 'ask')
  assert.equal(effect('except', 'shell', 'ls'), 'ask')
  assert.equal(effect('except', 'shell', 'rm x'), 'deny')
  // An agent's own rules are read after the content's, and keep deciding.
  assert.equal(effect('own', 'shell', 'x'), 'allow')
  assert.equal(effect('twoStars', 'edit', 'x'), 'deny')
  assert.equal(effect('ownDeny', 'edit', 'x'), 'deny')
  assert.equal(effect('ownAllow', 'edit', 'x'), 'allow')
})

test('Ask mode asks before a tool of the computer’s desktop', () => {
  const config = added(['nuphos-desktop'], { permission: {} })

  assert.equal(applied(config.permission, 'nuphos-desktop_click'), 'ask')
  // Plan mode reads its own rules after these.
  const plan = { ...config.permission, ...config.agent.plan.permission }
  assert.equal(applied(plan, 'nuphos-desktop_click'), 'ask')
})
