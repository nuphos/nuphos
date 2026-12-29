import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, writeFile, rm, symlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createServer as createTlsServer } from 'node:https'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { nuphosReplyImages, nuphosUploadReplyImages } from '../image/reply-images.mjs'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1kAAAAASUVORK5CYII=',
  'base64',
)
const groupId = '0123456789abcdef01234567'
const marker = `https://nuphos.ai/_reply-images/${groupId}`
const env = {
  NUPHOS_TOKEN: 'test-only',
  NUPHOS_SESSION_ID: 'session',
  TEAM: 'team',
  NUPHOS_BACKEND_URL: 'https://backend.invalid',
}
// The tests that mock fetch need a computer without a proxy, whatever runs them.
for (const name of ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY']) {
  delete process.env[name]
  delete process.env[name.toLowerCase()]
}
async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'reply-images-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  await writeFile(join(cwd, '畫面 preview.png'), png)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options })
    return {
      ok: true,
      json: async () =>
        String(url).endsWith('/finalize')
          ? { status: 'ready' }
          : {
              groupId,
              expiresAt: new Date(Date.now() + 60000).toISOString(),
              files: [{ uploadUrl: 'https://store.invalid/image' }],
            },
    }
  })
  return { cwd, calls, state: { cwd, env, cache: new Map() } }
}

test('uploads a Unicode/spaced path, file URL and relative path once; leaves remote URLs and code untouched', async (t) => {
  const { cwd, calls, state } = await fixture(t)
  const source = `![one](<${join(cwd, '畫面 preview.png')}>)\n![two](<${pathToFileURL(join(cwd, '畫面 preview.png'))}>)\n![three](%E7%95%AB%E9%9D%A2%20preview.png)\n![remote](https://example.com/img.png)\n\`![code](missing.png)\`\n\`\`\`md\n![example](missing.png)\n\`\`\``
  const output = await nuphosUploadReplyImages(source, state)
  assert.equal(output.split(marker).length, 4)
  assert.ok(output.includes('![example](missing.png)'))
  assert.ok(output.includes('![remote](https://example.com/img.png)'))
  assert.equal(calls.length, 3)
  assert.equal(calls[1].options.headers.Authorization, undefined)
  assert.deepEqual(calls[1].options.body, png)
})

test('rejects traversal, symlinks, oversized, missing and disguised non-images without uploading bytes', async (t) => {
  const { cwd, calls, state } = await fixture(t)
  const outside = await mkdtemp(join(tmpdir(), 'reply-outside-'))
  t.after(() => rm(outside, { recursive: true, force: true }))
  await writeFile(join(outside, 'secret.png'), png)
  await symlink(join(outside, 'secret.png'), join(cwd, 'link.png'))
  await writeFile(join(cwd, 'fake.png'), 'not an image')
  await writeFile(join(cwd, 'big.png'), Buffer.alloc(5 * 1024 * 1024 + 1))
  for (const file of [
    join(outside, 'secret.png'),
    'link.png',
    'fake.png',
    'big.png',
    'missing.png',
  ]) {
    const output = await nuphosUploadReplyImages(`![x](<${file}>)`, state)
    assert.match(output, /Image unavailable/)
    assert.ok(!output.includes(cwd))
  }
  assert.equal(calls.length, 0)
})

test('upload failures are visible and retried on a later reply', async (t) => {
  const { state, calls } = await fixture(t)
  globalThis.fetch.mock.mockImplementationOnce(async () => ({ ok: false }))
  const source = '![x](%E7%95%AB%E9%9D%A2%20preview.png)'
  assert.match(await nuphosUploadReplyImages(source, state), /could not be uploaded/)
  assert.match(await nuphosUploadReplyImages(source, state), /_reply-images/)
  assert.equal(calls.length, 3)
})

test('without a backend URL the image is not sent anywhere', async (t) => {
  const { state, calls } = await fixture(t)
  const { NUPHOS_BACKEND_URL: _, ...rest } = env
  state.env = rest
  const source = '![x](%E7%95%AB%E9%9D%A2%20preview.png)'
  assert.match(await nuphosUploadReplyImages(source, state), /could not be uploaded/)
  assert.equal(calls.length, 0)
})

for (const provider of ['claude-code', 'codex'])
  test(`${provider}: split Markdown is uploaded before prompt completion, with plain text still streaming`, async (t) => {
    const { cwd, calls } = await fixture(t)
    const sent = []
    const agent = {
      prompt: async () => {
        const notify = (text) =>
          provider === 'codex'
            ? agent.connection.notify('session/update', {
                sessionId: 'native',
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
              })
            : agent.client.sessionUpdate({
                sessionId: 'native',
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
              })
        await notify('Here is the preview. ')
        assert.equal(sent.length, 1)
        await notify('!')
        await notify('[screen](%E7%95%AB%E9%9D%A2%20preview.png)')
        return { stopReason: 'end_turn' }
      },
    }
    if (provider === 'codex')
      agent.connection = { notify: async (method, value) => sent.push(value) }
    else agent.client = { sessionUpdate: async (value) => sent.push(value) }
    const meta =
      provider === 'codex' ? { 'ai.nuphos/codex': { env } } : { claudeCode: { options: { env } } }
    nuphosReplyImages(agent, { cwd, _meta: meta }, { sessionId: 'native' })
    // Production refreshes credentials at upload time; this isolated fixture uses its fake principal.
    agent.nuphosReplyImageState.get('native').credentialsDir = undefined
    await agent.prompt({ sessionId: 'native' })
    assert.equal(sent.length, 2)
    assert.match(sent[1].update.content.text, /_reply-images/)
    assert.equal(calls.length, 3)
  })

for (const provider of ['claude-code', 'codex'])
  test(`${provider}: punctuation and code do not freeze subsequent streaming chunks`, async () => {
    const sent = []
    const agent = { prompt: async () => {} }
    if (provider === 'codex')
      agent.connection = { notify: async (_method, value) => sent.push(value.update.content.text) }
    else agent.client = { sessionUpdate: async (value) => sent.push(value.update.content.text) }
    const meta =
      provider === 'codex' ? { 'ai.nuphos/codex': { env } } : { claudeCode: { options: { env } } }
    nuphosReplyImages(agent, { cwd: '/tmp', _meta: meta }, { sessionId: 'native' })
    const notify = async (text) => {
      const update = {
        sessionId: 'native',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
      }
      if (provider === 'codex') await agent.connection.notify('session/update', update)
      else await agent.client.sessionUpdate(update)
    }
    for (const chunk of [
      'Done! ',
      'Now running the build, ',
      'step 2 of 40, ',
      '`inline code` keeps streaming ',
      'step 3 of 40...',
    ]) {
      const before = sent.join('')
      await notify(chunk)
      assert.equal(sent.join(''), before + chunk)
    }
  })

const uploadScript = `
  const { nuphosUploadReplyImages } = await import(process.argv[1])
  const { cwd, env, timeout, exit } = JSON.parse(process.argv[2])
  const uploadSignal = timeout ? AbortSignal.timeout(timeout) : undefined
  const state = { cwd, env, cache: new Map(), uploadSignal }
  console.log(await nuphosUploadReplyImages('![x](image.png)', state))
  if (exit) process.exit()`

/**
 * Uploads a reply image from a process whose only proxy variables are \`proxyEnv\`, to an HTTPS
 * backend and store that only the proxy can resolve, unless \`local\` puts them on localhost.
 */
async function uploadThrough(t, { proxyEnv, connected = 'tunnel', local = false, timeout }) {
  const cwd = await mkdtemp(join(tmpdir(), 'reply-images-proxy-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  await writeFile(join(cwd, 'image.png'), png)
  const [keyFile, certFile] = [join(cwd, 'key.pem'), join(cwd, 'cert.pem')]
  execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=test'],
      ...['-addext', 'subjectAltName=DNS:backend.invalid,DNS:store.invalid,DNS:localhost'],
      ...['-keyout', keyFile, '-out', certFile],
    ],
    { stdio: 'ignore' },
  )

  const requests = []
  const backend = createTlsServer(
    { key: await readFile(keyFile), cert: await readFile(certFile) },
    async (request, response) => {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      requests.push({ method: request.method, url: request.url, body: Buffer.concat(chunks) })
      if (connected === 'silent backend') return
      const store = local ? `https://localhost:${backend.address().port}` : 'https://store.invalid'
      response.end(
        JSON.stringify(
          request.url.endsWith('/finalize')
            ? { status: 'ready' }
            : {
                groupId,
                expiresAt: new Date(Date.now() + 60_000).toISOString(),
                files: [{ uploadUrl: `${store}/image` }],
              },
        ),
      )
    },
  ).listen(0, 'localhost')
  await once(backend, 'listening')

  const reached = []
  const authorizations = []
  const sockets = new Set()
  const proxy = createServer((request, response) => {
    reached.push(request.url)
    response.writeHead(502).end()
  })
  proxy.on('connect', (request, socket) => {
    reached.push(request.url)
    authorizations.push(request.headers['proxy-authorization'])
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket)).on('error', () => {})
    if (connected === 'silent proxy') return
    if (connected === 'refused') {
      socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')
      return
    }
    const { address, port } = backend.address()
    const upstream = connect(port, address, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      socket.pipe(upstream).pipe(socket)
    })
    upstream.on('error', () => socket.destroy())
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    backend.closeAllConnections()
    backend.close()
    proxy.close()
  })

  const base = local ? `https://localhost:${backend.address().port}` : env.NUPHOS_BACKEND_URL
  const child = spawn(
    process.execPath,
    [
      ...['--input-type=module', '-e', uploadScript],
      new URL('../image/reply-images.mjs', import.meta.url).href,
      JSON.stringify({
        cwd,
        env: { ...env, NUPHOS_BACKEND_URL: base },
        timeout,
        // Its connection to the proxy closes on a limit of its own, longer than this test.
        exit: connected === 'silent proxy',
      }),
    ],
    {
      env: {
        PATH: process.env.PATH,
        NODE_EXTRA_CA_CERTS: certFile,
        ...proxyEnv(`127.0.0.1:${proxy.address().port}`),
      },
      timeout: 8_000,
    },
  )
  let output = ''
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      output += chunk
    })
  const [code, signal] = await once(child, 'close')
  assert.deepEqual({ code, signal }, { code: 0, signal: null }, output)
  return { output, reached, requests, authorizations }
}

const throughProxy = ['backend.invalid:443', 'store.invalid:443', 'backend.invalid:443']

for (const [name, proxyEnv] of [
  ['HTTPS_PROXY', (proxy) => ({ HTTPS_PROXY: `http://${proxy}` })],
  ['https_proxy', (proxy) => ({ https_proxy: `http://${proxy}` })],
  [
    'ALL_PROXY, when HTTPS_PROXY has no scheme',
    (proxy) => ({ ALL_PROXY: `http://${proxy}`, HTTPS_PROXY: 'proxy.invalid:3128' }),
  ],
])
  test(`creates, stores and finalizes the upload through ${name}`, async (t) => {
    const { output, reached, requests } = await uploadThrough(t, { proxyEnv })
    assert.deepEqual(reached, throughProxy, output)
    const files = '/agent-sessions/session/teams/team/file-transfers'
    assert.deepEqual(
      requests.map(({ method, url }) => `${method} ${url}`),
      [`POST ${files}`, 'PUT /image', `POST ${files}/${groupId}/finalize`],
    )
    assert.deepEqual(requests[1].body, png)
    assert.equal(output.trim(), `![x](${marker})`)
  })

for (const [name, proxyEnv] of [
  [
    'for a host in NO_PROXY',
    (proxy) => ({ HTTPS_PROXY: `http://${proxy}`, NO_PROXY: 'example.com, .invalid' }),
  ],
  ['with NO_PROXY=*', (proxy) => ({ HTTPS_PROXY: `http://${proxy}`, NO_PROXY: '*' })],
  ['with a SOCKS proxy', (proxy) => ({ ALL_PROXY: `socks5://${proxy}` })],
  ['with a proxy that has no scheme', (proxy) => ({ HTTPS_PROXY: proxy })],
])
  test(`the upload connects directly ${name}`, async (t) => {
    const { output, reached } = await uploadThrough(t, { proxyEnv })
    assert.deepEqual(reached, [])
    assert.match(output, /could not be uploaded/)
  })

test('the upload reaches a backend on this computer without the proxy', async (t) => {
  const { output, reached, requests } = await uploadThrough(t, {
    proxyEnv: (proxy) => ({ ALL_PROXY: `http://${proxy}`, NO_PROXY: 'example.com' }),
    local: true,
  })
  assert.deepEqual(reached, [])
  assert.equal(requests.length, 3)
  assert.equal(output.trim(), `![x](${marker})`)
})

test('a proxy that refuses the upload does not put its password in the reply', async (t) => {
  const { output, authorizations } = await uploadThrough(t, {
    proxyEnv: (proxy) => ({ HTTPS_PROXY: `http://user:not-shown@${proxy}` }),
    connected: 'refused',
  })
  const expected = `Basic ${Buffer.from('user:not-shown').toString('base64')}`
  assert.deepEqual(authorizations, [expected])
  assert.match(output, /could not be uploaded/)
  assert.doesNotMatch(output, /not-shown/)
})

for (const connected of ['silent proxy', 'silent backend'])
  test(`an upload that times out ends its reply with a ${connected}`, async (t) => {
    const { output, reached } = await uploadThrough(t, {
      proxyEnv: (proxy) => ({ HTTPS_PROXY: `http://${proxy}` }),
      connected,
      timeout: 1_000,
    })
    assert.deepEqual(reached, ['backend.invalid:443'])
    assert.match(output, /could not be uploaded/)
  })
