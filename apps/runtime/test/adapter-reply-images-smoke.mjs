/* eslint-disable sonarjs/no-internal-api-use -- Exercise the pinned ACP artifacts used in the runtime image. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const provider = process.argv[2]
assert.ok(['claude', 'codex'].includes(provider), 'Expected claude or codex')

// Only the Codex CLI has no library entry. Patch a copy with the image's own
// build command, then expose its server class instead of starting stdio.
async function codexServer(cwd) {
  const dir = new URL('../image/codex-acp/', import.meta.url)
  const target = join(cwd, 'codex.mjs')
  await copyFile(new URL('node_modules/@agentclientprotocol/codex-acp/dist/index.js', dir), target)
  execFileSync(process.execPath, [fileURLToPath(new URL('patch-adapter.mjs', dir)), target])
  const source = await readFile(target, 'utf8')
  const startup = '  startAcpServer();'
  assert.equal(source.split(startup).length, 2, 'Expected a single Codex stdio entry')
  await writeFile(target, source.replace(startup, '') + '\nexport { CodexAcpServer };\n')
  return (await import(pathToFileURL(target).href)).CodexAcpServer
}

async function candidate(cwd, receive) {
  if (provider === 'claude') {
    const { ClaudeAcpAgent } =
      await import('../image/claude-agent-acp/node_modules/@agentclientprotocol/claude-agent-acp/dist/acp-agent.js')
    const agent = new ClaudeAcpAgent({ sessionUpdate: receive })
    agent.createSession = async () => ({ sessionId: 'new' })
    agent.getOrCreateSession = async ({ sessionId }) => {
      agent.sessions[sessionId] = {}
      return {}
    }
    agent.sendAvailableCommandsUpdate = () => {}
    return agent
  }

  const CodexAcpServer = await codexServer(cwd)
  const agent = new CodexAcpServer(
    {
      notify(method, value) {
        assert.equal(method, 'session/update')
        return receive(value)
      },
    },
    {},
  )
  const model = { currentModelId: 'stub', availableModels: [] }
  agent.getOrCreateSession = async ({ sessionId }) => [sessionId ?? 'new', model, {}]
  agent.getOrCreateSessionWithHistory = async ({ sessionId }) => ({ sessionId, modelState: model })
  agent.getSessionState = () => ({})
  agent.createSessionConfigOptionsResponse = () => ({})
  return agent
}

test(`${provider} session hooks upload only real images and drain pending text`, async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'acp-images-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const oldDir = process.env.OPENAB_CREDENTIALS_DIR
  t.after(() => {
    if (oldDir === undefined) delete process.env.OPENAB_CREDENTIALS_DIR
    else process.env.OPENAB_CREDENTIALS_DIR = oldDir
  })
  process.env.OPENAB_CREDENTIALS_DIR = cwd
  await writeFile(join(cwd, 'NUPHOS_TOKEN'), 'stub')
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1kAAAAASUVORK5CYII=',
    'base64',
  )
  await writeFile(join(cwd, 'image.png'), png)
  const sent = []
  const agent = await candidate(cwd, ({ sessionId, update }) => {
    if (update.sessionUpdate === 'agent_message_chunk') sent.push([sessionId, update.content.text])
  })
  const uploads = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    uploads.push(options.method)
    if (options.method === 'PUT') {
      assert.deepEqual(options.body, png)
      return new Response()
    }
    if (url.endsWith('/finalize')) return Response.json({ status: 'ready' })
    return Response.json({ groupId: 'uploaded', files: [{ uploadUrl: 'https://upload.invalid' }] })
  })
  const send = async (sessionId, text) => {
    const update = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
    const message = { sessionId, update }
    if (provider === 'claude') await agent.client.sessionUpdate(message)
    else await agent.connection.notify('session/update', message)
  }
  const fenced = '\n```md\n![example](image.png)\n```\n'
  const reply = async (sessionId) => {
    await send(sessionId, 'before ![real](ima')
    await send(sessionId, 'ge.png) after' + fenced + 'tail ![')
  }
  // Replay occurs inside loadSession, before any prompt. Resume skips history.
  const replay = provider === 'claude' ? 'replaySessionHistory' : 'streamThreadHistory'
  agent[replay] = reply
  agent.prompt = ({ sessionId }) => reply(sessionId)
  const paramsFor = (id) => {
    const env = {
      NUPHOS_TOKEN: 'stub',
      NUPHOS_SESSION_ID: id,
      TEAM: 'team',
      NUPHOS_BACKEND_URL: 'https://backend.invalid',
    }
    const _meta =
      provider === 'claude' ? { claudeCode: { options: { env } } } : { 'ai.nuphos/codex': { env } }
    return { cwd, _meta, mcpServers: [] }
  }
  for (const id of ['new', 'load', 'resume']) {
    const params = paramsFor(id)
    if (id === 'new') await agent.newSession(params)
    else await agent[`${id}Session`]({ ...params, sessionId: id })
    if (id !== 'load') await agent.prompt({ sessionId: id })
    assert.deepEqual(uploads.splice(0), ['POST', 'PUT', 'POST'])
    assert.ok(sent.every(([session]) => session === id))
    assert.equal(
      sent
        .splice(0)
        .map(([, text]) => text)
        .join(''),
      'before ![real](https://nuphos.ai/_reply-images/uploaded) after' + fenced + 'tail ![',
    )
  }

  // A failed replay must drain text that arrived before the provider failed.
  agent[replay] = async (id) => {
    await send(id, 'partial ![')
    throw new Error('stub replay failure')
  }
  await assert.rejects(
    agent.loadSession({ ...paramsFor('failed'), sessionId: 'failed' }),
    /stub replay failure/,
  )
  assert.equal(sent.map(([, text]) => text).join(''), 'partial ![')
  assert.deepEqual(uploads, [])
})
