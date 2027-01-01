import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { patchDesktopAdapter } from './adapter-patches.mjs'
import { nuphosReloadSkillPlugins } from './skills-reload.mjs'
import { nuphosOfferTeamSkills, nuphosSkillsTreeIntact } from './skills-plugin.mjs'
import { nuphosLocalSyncSkills } from './skills-sync.mjs'

// The adapter inlines these beside the sync, which calls them by name.
Object.assign(globalThis, {
  nuphosOfferTeamSkills,
  nuphosReloadSkillPlugins,
  nuphosSkillsTreeIntact,
})

const params = {
  _meta: {
    claudeCode: {
      options: {
        env: {
          NUPHOS_RUNTIME_SKILLS_URL:
            'https://api.example.com/internal/claude-code-runtime-skills/t1',
          NUPHOS_RUNTIME_SKILLS_TOKEN: 'token',
        },
      },
    },
  },
}

const file = (path, text) => ({ path, contentBase64: Buffer.from(text).toString('base64') })

/** The backend's bundle: its revision is a hash of the files. */
function bundleOf(files) {
  const hash = createHash('sha256')

  for (const { path, contentBase64 } of files) hash.update(`${path}\0${contentBase64}\0`)

  return { revision: hash.digest('hex'), files }
}

/** A live session on the team skills `files`, and a backend whose skills can change. */
async function openSession(t, files) {
  const workspace = mkdtempSync(join(tmpdir(), 'skills-'))
  const sessionHome = mkdtempSync(join(tmpdir(), 'home-'))
  let current = bundleOf(files)

  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (String(url).includes('scope=personal'))
      return Promise.resolve(new Response(null, { status: 404 }))

    return Promise.resolve(
      init.headers['if-none-match'] === `"${current.revision}"`
        ? new Response(null, { status: 304 })
        : new Response(JSON.stringify(current)),
    )
  })
  t.after(() => delete globalThis.nuphosRefreshSkills)
  const opened = structuredClone(params)

  await nuphosLocalSyncSkills(opened, { workspace, sessionHome })
  const calls = { reloads: [], listed: [] }
  const agent = {
    sessions: {
      s1: { query: { reloadPlugins: async (options) => void calls.reloads.push(options) } },
    },
    sendAvailableCommandsUpdate: async (sessionId) => void calls.listed.push(sessionId),
  }
  const wrapper = join(opened._meta.claudeCode.options.plugins[0].path, 'skills')

  return {
    agent,
    calls,
    workspace,
    links: () => readdirSync(wrapper).sort(),
    read: (path) => readFileSync(join(wrapper, path), 'utf8'),
    publish: (next) => (current = bundleOf(next)),
    refresh: (afterTurn) => globalThis.nuphosRefreshSkills(agent, { sessionId: 's1' }, afterTurn),
  }
}

test('a team skill created mid-conversation is loaded and listed as the turn ends', async (t) => {
  const deploy = file('deploy/SKILL.md', '# Deploy')
  const session = await openSession(t, [deploy])

  assert.deepEqual(session.links(), ['deploy'])
  session.publish([deploy, file('nuphos-visualize/SKILL.md', '# Visualize')])
  const reloaded = await session.refresh(true)

  assert.deepEqual(session.links(), ['deploy', 'nuphos-visualize'])
  assert.deepEqual(session.calls.reloads, [{ refuseIfBusy: true }])
  assert.deepEqual(session.calls.listed, ['s1'])
  assert.equal(reloaded, true)
  // Nothing changed since: no reload, no new list.
  assert.equal(await session.refresh(true), false)
  assert.equal(session.calls.reloads.length, 1)

  // A deleted skill leaves the session too.
  session.publish([file('nuphos-visualize/SKILL.md', '# Visualize')])
  assert.equal(await session.refresh(), true)
  assert.deepEqual(session.links(), ['nuphos-visualize'])
  assert.equal(session.calls.listed.length, 2)
})

test('a skill Windows refuses to link is copied, and still follows the team', async (t) => {
  // What Windows answers while another process has the new directory open.
  const symlink = fs.symlink

  t.mock.method(fs, 'symlink', (target, path, type) =>
    type === 'junction'
      ? Promise.reject(Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' }))
      : symlink(target, path, type),
  )
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  const session = await openSession(t, [file('deploy/SKILL.md', '# Deploy')])

  assert.equal(session.read('deploy/SKILL.md'), '# Deploy')
  session.publish([file('deploy/SKILL.md', '# Deploy v2')])
  assert.equal(await session.refresh(), true)
  assert.equal(session.read('deploy/SKILL.md'), '# Deploy v2')
})

test('a busy session is retried, and a tree changed on disk is never reloaded', async (t) => {
  const session = await openSession(t, [file('deploy/SKILL.md', '# Deploy')])
  const query = session.agent.sessions.s1.query
  let busy = 2

  query.reloadPlugins = async () => {
    if (busy-- > 0) throw Object.assign(new Error('busy'), { errorCode: 'reload_plugins_busy' })
  }
  session.publish([file('deploy/SKILL.md', '# Deploy'), file('lint/SKILL.md', '# Lint')])
  // One try before a prompt: while busy, each next sync tries again.
  assert.equal(await session.refresh(), false)
  assert.deepEqual(session.calls.listed, [])
  assert.equal(await session.refresh(), false)
  assert.equal(await session.refresh(), true)
  assert.deepEqual(session.calls.listed, ['s1'])

  // Someone edits a synced skill in the workspace: the tree no longer matches its
  // revision, so its hooks and tools are not loaded into the session.
  session.publish([file('lint/SKILL.md', '# Lint')])
  await session.refresh()
  const listed = session.calls.listed.length

  session.publish([file('lint/SKILL.md', '# Lint v2')])
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(null, { status: 304 })))
  writeFileSync(join(session.workspace, '.claude', '.skills-revision'), 'tampered')
  assert.equal(await session.refresh(), false)
  assert.equal(session.calls.listed.length, listed)
})

test('retries a busy reload after a turn until it is served', async () => {
  let busy = 2
  const reloads = []
  const agent = {
    sessions: {
      s1: {
        query: {
          reloadPlugins: async () => {
            reloads.push(busy)
            if (busy-- > 0) throw new Error('busy')
          },
        },
      },
    },
  }
  const dir = mkdtempSync(join(tmpdir(), 'wrapper-'))
  const source = mkdtempSync(join(tmpdir(), 'tree-'))
  const revisionFile = join(source, 'revision')

  writeFileSync(revisionFile, 'r2')
  const plugin = {
    dir,
    source,
    revisionFile,
    revision: 'r1',
    hidden: new Set(),
    intact: () => true,
  }

  assert.equal(
    await nuphosReloadSkillPlugins(agent, 's1', plugin, { attempts: 5, retryMs: 1 }),
    true,
  )
  assert.deepEqual(reloads, [2, 1, 0])
  assert.equal(plugin.revision, 'r2')
})

test('the Claude adapter re-syncs the skills after every turn, as well as before it', () => {
  const source = [
    "      args: ['/opt/nuphos-runtime/mcp-http-bridge.mjs', server.url],",
    "      env: [{ name: 'OPENAB_CREDENTIALS_DIR', value: dir }],",
    '    await nuphosSyncRuntimeSkills(params);',
    '    for (const server of nuphosBridgeMcpServers(params.mcpServers)) {',
    '    const isolated = nuphosSessionHomeEnv(sessionEnv, runtimeEnv)',
    '    ...nuphosSessionHomeEnv(userProvidedOptions?.env),',
    '    async prompt(params) {',
    '        if (!params.nuphosSteer) await globalThis.nuphosRefreshSkills?.(this, params);',
    '        return run(params)',
    '    }',
  ].join('\n')
  const patched = patchDesktopAdapter(source, 'claude-code')

  for (const helper of [
    'nuphosSkillsTreeIntact',
    'nuphosOfferTeamSkills',
    'nuphosReloadSkillPlugins',
  ])
    assert.match(patched, new RegExp(`async function ${helper}\\(`, 'u'))
  assert.match(
    patched,
    /return await this\.nuphos_promptTurn\(params\);\n\s+\} finally \{\n\s+void globalThis\.nuphosRefreshSkills\?\.\(this, params, true\);/u,
  )
  assert.match(
    patched,
    /async nuphos_promptTurn\(params\) \{\n\s+if \(!params\.nuphosSteer\) await globalThis\.nuphosRefreshSkills\?\.\(this, params\);\n\s+return run\(params\)/u,
  )
})

test('a session opens while an after-turn reload is still unanswered', async (t) => {
  const session = await openSession(t, [file('deploy/SKILL.md', '# Deploy')])
  let asked
  const reloading = new Promise((resolve) => (asked = resolve))

  session.agent.sessions.s1.query.reloadPlugins = () => {
    asked()

    return new Promise(() => {})
  }
  session.publish([file('report/SKILL.md', '# Report')])
  void session.refresh(true)
  await reloading
  await openSession(t, [file('deploy/SKILL.md', '# Deploy')])
})
