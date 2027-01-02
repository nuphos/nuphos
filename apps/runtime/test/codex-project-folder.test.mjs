import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'

import {
  nuphosFolderSpellings,
  nuphosWithProjectFolder,
} from '../image/codex-acp/project-folder.mjs'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'nuphos-codex-folder-')))

after(() => rmSync(base, { recursive: true, force: true }))

/** A project with the given files, and the folder a conversation opens in it. */
function project(name, files, cwd = '.') {
  const root = join(base, name)

  mkdirSync(join(root, '.git'), { recursive: true })
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  mkdirSync(join(root, cwd), { recursive: true })

  return join(root, cwd)
}

/** The configuration a session gets, and the parameters Codex's own was read with. */
async function open(cwd, config = {}, account = {}) {
  const reads = []
  let covered
  const client = {
    connection: {
      nuphosCover: async (folders) => {
        covered = folders
      },
    },
    configRead: async (params) => {
      reads.push(params)

      return { config: account, layers: [] }
    },
  }

  const opened = await nuphosWithProjectFolder(client, config, cwd)

  // The process gets every folder the thread does; see app-server.mjs.
  assert.deepEqual(covered, Object.keys(opened.projects))

  return { ...opened, reads }
}

const untrusted = { trust_level: 'untrusted' }

test('every folder of a session is untrusted, whatever upstream marked', async () => {
  const cwd = project('trust', {}, 'packages/app')
  const extra = project('extra', {})
  const { projects, reads } = await open(cwd, {
    model: 'm',
    projects: { [cwd]: { trust_level: 'trusted' }, [extra]: { trust_level: 'trusted' } },
  })

  for (const dir of [cwd, dirname(cwd), join(base, 'trust'), base, '/', extra])
    assert.deepEqual(projects[dir], untrusted, dir)
  assert.ok(Object.values(projects).every(({ trust_level }) => trust_level === 'untrusted'))
  assert.deepEqual(reads, [{ includeLayers: false }], 'no folder layer is read')
})

test('a linked folder is untrusted by both of its paths', async () => {
  const real = project('linked-real', {}, 'app')
  const link = join(base, 'linked')

  symlinkSync(dirname(real), link)
  const { projects } = await open(join(link, 'app'))

  for (const dir of [join(link, 'app'), link, real, dirname(real)])
    assert.deepEqual(projects[dir], untrusted, dir)
})

/** What `run` gives where Node says it is on Windows. The paths stay this system's. */
async function onWindows(run) {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')

  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  try {
    return await run()
  } finally {
    Object.defineProperty(process, 'platform', platform)
  }
}

test('on Windows a folder is named in lower case for A to Z only, as Codex does', async () => {
  const cwd = project('Caf\u00c9-Work', {}, 'App')
  const { projects } = await onWindows(() => open(cwd))
  const inside = (dir) => dir.replaceAll('\\', '/').split('/').slice(-2).join('/')

  assert.ok(Object.keys(projects).map(inside).includes('caf\u00c9-work/app'))
  assert.deepEqual(
    Object.keys(projects).filter((dir) => /[A-Z\u00e9]/u.test(dir)),
    [],
  )
})

test('on Windows two paths that differ only in case are one folder', async () => {
  const real = project('twice', {})
  const written = join(base, 'TWICE')

  // Where the system itself ignores case, that path already is the folder.
  if (!existsSync(written)) symlinkSync(real, written)
  const folders = await onWindows(() => nuphosFolderSpellings(written))

  assert.deepEqual(folders, [...new Set(folders)])
  assert.equal(folders.filter((dir) => dir.endsWith('twice')).length, 1)
})

/** `<project>/way/../app`, where `way` is a link: `<project>/app` as text, `<beside>/app` on disk. */
function crossed(name, files, beside = {}) {
  const root = project(name, { 'app/x': '', ...files })
  const other = project(`${name}-beside`, { 'app/x': '', 'deep/x': '', ...beside })

  symlinkSync(join(other, 'deep'), join(root, 'way'))

  return { root, other, cwd: `${root}/way/../app` }
}

test('a path through a link and back is untrusted as text and on disk', async () => {
  const { root, other, cwd } = crossed('crossed', {})

  assert.equal(realpathSync.native(cwd), join(other, 'app'))
  for (const [folder, config] of [
    [cwd, {}],
    [project('crossed-start', {}), { projects: { [cwd]: { trust_level: 'trusted' } } }],
  ]) {
    const { projects } = await open(folder, config)

    for (const dir of [cwd, join(root, 'app'), root, join(other, 'app'), other, base, '/'])
      assert.deepEqual(projects[dir], untrusted, dir)
  }
})

test('a link in the folder such a path names as text is followed on disk', async () => {
  const { root, other, cwd } = crossed('crossed-link', {})

  rmSync(join(root, 'app'), { recursive: true })
  mkdirSync(join(base, 'crossed-end', 'app'), { recursive: true })
  symlinkSync(join(base, 'crossed-end', 'app'), join(root, 'app'))
  const { projects } = await open(cwd)

  for (const dir of [join(base, 'crossed-end', 'app'), join(base, 'crossed-end'), other])
    assert.deepEqual(projects[dir], untrusted, dir)
})

test('such a path gives the AGENTS.md of the folder Codex works in, and none outside', async () => {
  const { cwd } = crossed(
    'crossed-docs',
    { 'AGENTS.md': 'ROOT', 'app/AGENTS.md': 'APP' },
    { 'AGENTS.md': 'OUTSIDE', 'app/AGENTS.md': 'OUTSIDE' },
  )
  const { developer_instructions: text } = await open(cwd)

  assert.deepEqual(text.match(/ROOT|APP|OUTSIDE/gu), ['ROOT', 'APP'])
  const out = crossed('crossed-out', {}, { 'note.md': 'OUTSIDE' })

  symlinkSync(join(out.other, 'note.md'), join(out.root, 'app', 'AGENTS.md'))
  assert.equal((await open(out.cwd)).developer_instructions, undefined)
})

test('a folder that does not exist yet is untrusted too', async () => {
  const cwd = join(base, 'later', 'app')
  const { projects, developer_instructions } = await open(cwd)

  assert.deepEqual(projects[cwd], untrusted)
  assert.equal(developer_instructions, undefined)
})

test('a skill never adds an MCP server, whatever the session or the account says', async () => {
  const on = { skill_mcp_dependency_install: true }
  const { features } = await open(
    project('skills', {}),
    { features: { ...on, other: true } },
    { features: on },
  )

  assert.deepEqual(features, { skill_mcp_dependency_install: false, other: true })
})

test('the approval default stays what a trusted folder had', async () => {
  const cwd = project('approval', {})

  assert.equal((await open(cwd)).approval_policy, 'on-request')
  assert.equal((await open(cwd, {}, { approval_policy: 'never' })).approval_policy, 'never')
  assert.equal(
    (await open(cwd, { approval_policy: 'untrusted' }, { approval_policy: 'never' }))
      .approval_policy,
    'untrusted',
  )
})

test('AGENTS.md is plain text after the session instructions, one file per folder', async () => {
  const cwd = project(
    'docs',
    {
      'AGENTS.md': 'ROOT',
      'packages/AGENTS.md': 'HIDDEN',
      'packages/AGENTS.override.md': 'OVERRIDE',
      'packages/app/AGENTS.md': 'CWD',
      'packages/app/deeper/AGENTS.md': 'BELOW',
    },
    'packages/app',
  )

  writeFileSync(join(base, 'AGENTS.md'), 'ABOVE')
  const { developer_instructions: text } = await open(cwd, { developer_instructions: 'NUPHOS' })

  rmSync(join(base, 'AGENTS.md'))
  assert.deepEqual(text.match(/NUPHOS|ROOT|HIDDEN|OVERRIDE|CWD|BELOW|ABOVE/gu), [
    'NUPHOS',
    'ROOT',
    'OVERRIDE',
    'CWD',
  ])
  assert.match(text, /not from Nuphos or the user\./u)
})

test("the account's own limits on project instructions still apply", async () => {
  const cwd = project('limits', { 'AGENTS.md': 'a'.repeat(40_000), 'NOTES.md': 'NOTES' })
  const count = async (account) =>
    (await open(cwd, {}, account)).developer_instructions?.match(/a{20,}/u)?.[0].length

  assert.equal(await count({}), 32 * 1024)
  assert.equal(await count({ project_doc_max_bytes: 100 }), 100)
  assert.equal(await count({ project_doc_max_bytes: 0 }), undefined)
  rmSync(join(cwd, 'AGENTS.md'))
  const other = { project_doc_fallback_filenames: ['../x/AGENTS.md', 'NOTES.md'] }

  assert.match((await open(cwd, {}, other)).developer_instructions, /NOTES$/u)
})

test('a linked AGENTS.md is read inside the project only', async () => {
  const cwd = project('links', { 'docs/guide.md': 'INSIDE' }, 'app')
  const outside = join(base, 'outside.md')

  writeFileSync(outside, 'OUTSIDE')
  symlinkSync(join(base, 'links', 'docs', 'guide.md'), join(base, 'links', 'AGENTS.md'))
  symlinkSync(outside, join(cwd, 'AGENTS.md'))
  const { developer_instructions: text } = await open(cwd)

  assert.match(text, /INSIDE/u)
  assert.doesNotMatch(text, /OUTSIDE/u)
})

/** What the agent is told when AGENTS.md in a project is a link along these paths. */
async function linked(name, files, chain) {
  const cwd = project(name, files)
  const [target, ...links] = chain.map((path) => join(cwd, path)).reverse()

  links.reduce((to, link) => {
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(to, link)

    return link
  }, target)

  return (await open(cwd)).developer_instructions
}

test('a link counts by the file it ends at, however it gets there', async () => {
  const files = { 'docs/guide.md': 'INSIDE' }
  const out = join('..', 'way')

  assert.match(
    await linked('chain-in', files, ['AGENTS.md', 'a.md', 'b/c.md', 'docs/guide.md']),
    /INSIDE$/u,
  )
  assert.match(
    await linked('chain-back', files, ['AGENTS.md', join(out, 'back.md'), 'docs/guide.md']),
    /INSIDE$/u,
  )
  mkdirSync(join(base, 'way'), { recursive: true })
  writeFileSync(join(base, 'way', 'end.md'), 'OUTSIDE')
  assert.equal(
    await linked('chain-out', files, ['AGENTS.md', 'a.md', 'b/c.md', join(out, 'end.md')]),
    undefined,
  )
})

test('a folder beside the project whose name starts the same is outside it', async () => {
  project('near-other', { 'x.md': 'OUTSIDE' })
  assert.equal(await linked('near', {}, ['AGENTS.md', join('..', 'near-other', 'x.md')]), undefined)
})

test("Git's own folder is never read, by any file name", async () => {
  const text = 'url = https://example.com/x.git'
  const targets = ['.git/config', '.GIT/config', 'sub/.git/config', 'sub/.Git/modules/x/config']

  for (const [index, target] of targets.entries()) {
    const files = { [target]: text }

    assert.equal(await linked(`git-${index}`, files, ['AGENTS.md', target]), undefined, target)
    for (const name of ['AGENTS.override.md', 'NOTES.md']) {
      const cwd = project(`git-${index}-${name}`, files)

      symlinkSync(join(cwd, target), join(cwd, name))
      const account = { project_doc_fallback_filenames: ['NOTES.md'] }

      assert.equal((await open(cwd, {}, account)).developer_instructions, undefined, name)
    }
  }
  // A folder on the way to the file may be the link.
  const cwd = project('git-by-folder', { '.git/info/AGENTS.md': text })

  symlinkSync(join(cwd, '.git', 'info'), join(cwd, 'app'))
  assert.equal((await open(join(cwd, 'app'))).developer_instructions, undefined)
  assert.match(
    await linked('github', { '.github/x.md': 'INSIDE' }, ['AGENTS.md', '.github/x.md']),
    /INSIDE$/u,
  )
})
