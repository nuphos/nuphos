import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, mock, test } from 'node:test'

import { isEnvelope } from '../vault/envelope.ts'

import { mockTeamKeys } from './team-keys.test-helper.ts'

let importLocalSession: typeof import('./local-session-import.ts').importLocalSession
const calls: { method: string; route: string; body: unknown }[] = []
// Conversations whose import the backend fails.
const failingTitles = new Set<string>()
const originalHome = process.env.HOME
const originalConfigHome = process.env.XDG_CONFIG_HOME
const originalAppData = process.env.APPDATA
let home: string
let sessionPath: string

before(async () => {
  // A real session log under a temp HOME, so the import goes through the same
  // listing the composer menu shows instead of a mocked allow-list.
  home = mkdtempSync(path.join(os.tmpdir(), 'import-home-'))

  process.env.HOME = home
  process.env.XDG_CONFIG_HOME = path.join(home, '.config')
  process.env.APPDATA = path.join(home, '.config')
  const projects = path.join(home, '.claude', 'projects', 'repo')

  mkdirSync(projects, { recursive: true })
  sessionPath = path.join(projects, 'a.jsonl')
  writeFileSync(
    sessionPath,
    `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Scale the cluster' } })}\n`,
  )
  mockTeamKeys()
  mock.module('./http.ts', {
    namedExports: {
      callJson: (method: string, route: string, body: unknown) => {
        calls.push({ method, route, body })
        if (failingTitles.has((body as { title?: string }).title ?? '')) {
          return Promise.reject(new Error('Bad gateway'))
        }

        return Promise.resolve({ ok: true })
      },
      teamQuery: (teamId?: string) => (teamId ? `?teamId=${teamId}` : ''),
    },
  })
  ;({ importLocalSession } = await import('./local-session-import.ts'))
})

after(() => {
  process.env.HOME = originalHome
  process.env.XDG_CONFIG_HOME = originalConfigHome
  process.env.APPDATA = originalAppData
})

const args = {
  teamId: 'team',
  runtimeId: 'runtime-1',
  agentRuntime: 'claude-code' as const,
  permissionMode: 'bypass' as const,
}

test('refuses an id the session list does not contain', async () => {
  await assert.rejects(
    () => importLocalSession({ source: 'claude-code', id: '/etc/passwd', ...args }),
    /recent sessions/u,
  )
  assert.equal(calls.length, 0)
})

test('imports a listed session as a new conversation stamped with the runtime', async () => {
  const result = await importLocalSession({ source: 'claude-code', id: sessionPath, ...args })

  assert.equal(result.messageCount, 1)
  assert.equal(result.title, 'Scale the cluster')
  assert.equal(calls.length, 1)
  const call = calls[0]
  const body = call?.body as {
    runtimeId: string
    agentRuntime: string
    permissionMode?: string
    baseIndex?: number
    messages: { role: string }[]
  }

  assert.equal(call?.method, 'PUT')
  assert.equal(
    call?.route,
    `/agent/conversations/${encodeURIComponent(result.sessionId)}/transcript?teamId=team`,
  )
  assert.equal(body.runtimeId, 'runtime-1')
  assert.equal(body.agentRuntime, 'claude-code')
  // Without it the backend leaves the new conversation in Auto Mode.
  assert.equal(body.permissionMode, 'bypass')
  // A fresh conversation must carry the whole transcript, never a windowed tail.
  assert.equal(body.baseIndex, undefined)
  assert.deepEqual(
    body.messages.map((message) => message.role),
    ['user'],
  )
})

test('an encrypted team imports the history only as ciphertext, its title too', async () => {
  calls.length = 0
  await importLocalSession({
    source: 'claude-code',
    id: sessionPath,
    ...args,
    teamId: 'sealed-team',
  })
  const body = calls[0]?.body as { title: string; messages: { parts: { text: string }[] }[] }

  assert.match(body.title, /^sealed-for:name:e2e1\./u)
  assert.ok(isEnvelope(body.messages[0]!.parts[0]!.text))
  assert.doesNotMatch(JSON.stringify(body), /Scale the cluster/u)
})

// Claude Desktop keeps one record per session; a side session names the record
// of the session that started it.
function writeDesktopSessions(
  project: string,
  sessions: { id: string; parent: string | null; prompt: string }[],
): string {
  const projects = path.join(home, '.claude', 'projects', project)
  const appData =
    process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support')
      : path.join(home, '.config')
  const records = path.join(appData, 'Claude', 'claude-code-sessions', 'acct', 'org')

  mkdirSync(projects, { recursive: true })
  mkdirSync(records, { recursive: true })
  for (const session of sessions) {
    writeFileSync(
      path.join(projects, `cli-${session.id}.jsonl`),
      `${JSON.stringify({ type: 'user', message: { role: 'user', content: session.prompt } })}\n`,
    )
    writeFileSync(
      path.join(records, `local_${session.id}.json`),
      JSON.stringify({
        sessionId: `local_${session.id}`,
        cliSessionId: `cli-${session.id}`,
        ...(session.parent
          ? { spawnedFrom: { sessionId: `local_${session.parent}`, sideSession: true } }
          : {}),
      }),
    )
  }
  calls.length = 0

  return projects
}

// Conversation title -> the title of the conversation it was nested under.
function nesting(): Map<string, string | undefined> {
  const titles = new Map<string, string>()
  const parents = new Map<string, string>()

  for (const call of calls) {
    const [, id = '', kind] = /^\/agent\/conversations\/([^/]+)\/(\w+)/u.exec(call.route) ?? []

    if (kind === 'transcript') titles.set(id, (call.body as { title: string }).title)
    if (kind === 'parent')
      parents.set(id, (call.body as { parentSessionId: string }).parentSessionId)
  }

  return new Map(
    [...parents].map(([id, parent]) => [titles.get(id) ?? id, titles.get(parent)] as const),
  )
}

test('imports a Claude Desktop session with its side sessions nested under it', async () => {
  const projects = writeDesktopSessions('demo', [
    { id: 'plan', parent: null, prompt: 'Plan the demo site' },
    { id: 'footer', parent: 'plan', prompt: 'Write the footer' },
    { id: 'links', parent: 'footer', prompt: 'Check the footer links' },
  ])

  const result = await importLocalSession({
    source: 'claude-code',
    id: path.join(projects, 'cli-plan.jsonl'),
    withChildren: true,
    ...args,
  })

  assert.equal(result.title, 'Plan the demo site')
  assert.deepEqual({ children: result.children, failed: result.failed }, { children: 2, failed: 0 })
  assert.deepEqual(
    nesting(),
    new Map([
      ['Write the footer', 'Plan the demo site'],
      ['Check the footer links', 'Write the footer'],
    ]),
  )
  // Side sessions start in the same mode as the session they came from.
  assert.deepEqual(
    calls
      .filter((call) => call.route.includes('/transcript'))
      .map((call) => (call.body as { permissionMode?: string }).permissionMode),
    ['bypass', 'bypass', 'bypass'],
  )
})

test('a side session that fails to import does not fail the session it nests under', async () => {
  const projects = writeDesktopSessions('shop', [
    { id: 'shop', parent: null, prompt: 'Plan the shop' },
    { id: 'cart', parent: 'shop', prompt: 'Build the cart' },
    { id: 'tax', parent: 'cart', prompt: 'Add sales tax' },
    { id: 'search', parent: 'shop', prompt: 'Add search' },
  ])

  failingTitles.add('Build the cart')
  try {
    const result = await importLocalSession({
      source: 'claude-code',
      id: path.join(projects, 'cli-shop.jsonl'),
      withChildren: true,
      ...args,
    })

    assert.equal(result.title, 'Plan the shop')
    assert.deepEqual(
      { children: result.children, failed: result.failed },
      { children: 2, failed: 1 },
    )
    // What the failed session started still lands under the nearest imported one.
    assert.deepEqual(
      nesting(),
      new Map([
        ['Add search', 'Plan the shop'],
        ['Add sales tax', 'Plan the shop'],
      ]),
    )
  } finally {
    failingTitles.clear()
  }
})
