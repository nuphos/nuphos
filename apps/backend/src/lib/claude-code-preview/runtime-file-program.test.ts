import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { parseRuntimeFile } from './runtime-file-codec'
import {
  RUNTIME_FILE_LIMIT,
  RUNTIME_FILE_OUTPUT_MAX,
  RUNTIME_FILE_PROGRAM,
} from './runtime-file-program'

test('Bot import writes verified bytes, retries safely and refuses another session or symlink destination', async () => {
  const root = await mkdtemp(join(tmpdir(), 'runtime-import-'))
  const bytes = Buffer.from('a synthetic report')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const run = (path: string, patch: Record<string, unknown> = {}) =>
    JSON.parse(
      execFileSync(
        // eslint-disable-next-line sonarjs/no-os-command-from-path -- Runs the installed Node interpreter against synthetic temporary files, without a shell.
        'node',
        [
          '--input-type=module',
          '-e',
          `globalThis.fetch = async () => new Response(Buffer.from(${JSON.stringify(bytes.toString('base64'))}, 'base64'));\n${RUNTIME_FILE_PROGRAM}`,
        ],
        {
          input: JSON.stringify({
            action: 'import',
            workspace: root,
            sessionId: 'bot-one',
            path,
            url: 'https://fixture.invalid/file',
            size: bytes.length,
            sha256,
            ...patch,
          }),
          encoding: 'utf8',
          timeout: 5000,
        },
      ),
    )

  try {
    expect(run('imported/bot-one/notes/report.md')).toEqual({
      imported: true,
      size: bytes.length,
      sha256,
    })
    expect(await readFile(join(root, 'imported/bot-one/notes/report.md'), 'utf8')).toBe(
      'a synthetic report',
    )
    expect(run('imported/bot-one/notes/report.md').imported).toBe(true)
    expect(run('imported/bot-two/leak.md').error).toBe('forbidden_path')
    expect(run('imported/bot-one/wrong.md', { sha256: '0'.repeat(64) }).error).toBeDefined()
    expect(run('imported/bot-one/oversized.md', { size: 1 }).error).toBeDefined()
    await writeFile(join(root, 'imported/bot-one/notes/report.md'), 'changed by the owner')
    expect(run('imported/bot-one/notes/report.md').error).toBeDefined()
    expect(await readFile(join(root, 'imported/bot-one/notes/report.md'), 'utf8')).toBe(
      'changed by the owner',
    )
    await symlink(root, join(root, 'imported/bot-one/escape'))
    expect(run('imported/bot-one/escape/outside.md').error).toBe('forbidden_path')
    const emptyHash = createHash('sha256').update('').digest('hex')

    expect(run('imported/bot-one/empty', { size: 0, sha256: emptyHash }).imported).toBe(true)
    expect(await readFile(join(root, 'imported/bot-one/empty'))).toHaveLength(0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the cloud panel runner reads JSON params and returns exact binary bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'runtime-file-'))

  try {
    const bytes = Buffer.from([0, 255, 10, 128])

    await writeFile(join(root, 'image.bin'), bytes)
    await writeFile(join(root, 'runner.mjs'), RUNTIME_FILE_PROGRAM)
    await writeFile(
      join(root, 'params.json'),
      JSON.stringify({ path: 'image.bin', workspace: root }),
    )
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- Executes the fixture with the installed Node interpreter, without a shell.
    const output = execFileSync('node', [join(root, 'runner.mjs'), root], {
      env: { PATH: process.env.PATH },
      encoding: 'utf8',
      timeout: 5000,
    })

    expect(JSON.parse(output)).toEqual({
      name: 'image.bin',
      size: 4,
      data: bytes.toString('base64'),
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a file at the preview limit is read whole within the job output limit, one byte more is refused', async () => {
  const root = await mkdtemp(join(tmpdir(), 'runtime-limit-'))
  const run = (name: string) =>
    execFileSync(
      // eslint-disable-next-line sonarjs/no-os-command-from-path -- Runs the installed Node interpreter against synthetic temporary files, without a shell.
      'node',
      ['--input-type=module', '-e', RUNTIME_FILE_PROGRAM],
      {
        input: JSON.stringify({ path: name, workspace: root }),
        encoding: 'utf8',
        timeout: 10_000,
      },
    )

  try {
    await writeFile(join(root, 'at-limit.html'), Buffer.alloc(RUNTIME_FILE_LIMIT, 97))
    await writeFile(join(root, 'over.html'), Buffer.alloc(RUNTIME_FILE_LIMIT + 1, 97))
    const output = run('at-limit.html')

    expect(output.length).toBeLessThan(RUNTIME_FILE_OUTPUT_MAX)
    expect(parseRuntimeFile(output).size).toBe(RUNTIME_FILE_LIMIT)
    expect(JSON.parse(run('over.html'))).toEqual({ error: 'file_too_large' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('directory browsing stays inside the workspace and omits symlinks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'runtime-directory-'))
  const outside = await mkdtemp(join(tmpdir(), 'runtime-outside-'))

  try {
    await writeFile(join(outside, 'secret'), 'private')
    await mkdir(join(root, 'folder'))
    await writeFile(join(root, 'file.txt'), 'hello')
    await symlink(outside, join(root, 'escape'))
    const list = (path: string) =>
      JSON.parse(
        // eslint-disable-next-line sonarjs/no-os-command-from-path -- Uses the installed Node interpreter without a shell.
        execFileSync('node', ['--input-type=module', '-e', RUNTIME_FILE_PROGRAM], {
          input: JSON.stringify({ path, workspace: root, action: 'list' }),
          encoding: 'utf8',
          timeout: 5000,
        }),
      )

    expect(list('/workspace')).toEqual({
      entries: [
        { name: 'folder', kind: 'directory' },
        { name: 'file.txt', kind: 'file' },
      ],
      truncated: false,
    })
    expect(list('folder')).toEqual({ entries: [], truncated: false })
    expect(list('escape')).toEqual({ error: 'forbidden_path' })
    expect(list(outside)).toEqual({ error: 'forbidden_path' })
    expect(list('..')).toEqual({ error: 'forbidden_path' })
    expect(list('file.txt')).toEqual({ error: 'not_a_directory' })
    for (let i = 0; i < 501; i++) await writeFile(join(root, 'folder', String(i)), '')
    expect(list('folder').entries).toHaveLength(500)
    expect(list('folder').truncated).toBe(true)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test("the conversation owner's session home is readable, except its dot-entries", async () => {
  const root = await mkdtemp(join(tmpdir(), 'runtime-home-'))
  const workspace = join(root, 'workspace')
  const homes = join(root, '.nuphos', 'session-homes')
  const home = join(homes, createHash('sha256').update('s1').digest('hex'))
  const other = join(homes, createHash('sha256').update('s2').digest('hex'))

  try {
    await mkdir(workspace)
    await mkdir(join(home, 'recordings'), { recursive: true })
    await mkdir(join(home, '.aws'))
    await mkdir(other)
    await writeFile(join(home, 'recordings', 'box1.mp4'), 'video')
    await writeFile(join(home, '.aws', 'credentials'), 'secret')
    await writeFile(join(home, '.gitconfig'), 'secret')
    await writeFile(join(other, 'file.txt'), 'theirs')
    const run = (params: Record<string, unknown>) =>
      JSON.parse(
        // eslint-disable-next-line sonarjs/no-os-command-from-path -- Uses the installed Node interpreter without a shell.
        execFileSync('node', ['--input-type=module', '-e', RUNTIME_FILE_PROGRAM], {
          input: JSON.stringify({ workspace, sessionId: 's1', ...params }),
          env: { PATH: process.env.PATH, HOME: root },
          encoding: 'utf8',
          timeout: 5000,
        }),
      )

    expect(run({ path: join(home, 'recordings', 'box1.mp4') })).toEqual({
      name: 'box1.mp4',
      size: 5,
      data: Buffer.from('video').toString('base64'),
    })
    expect(run({ path: home, action: 'list' })).toEqual({
      entries: [{ name: 'recordings', kind: 'directory' }],
      truncated: false,
    })
    expect(run({ path: join(home, '.aws', 'credentials') })).toEqual({ error: 'forbidden_path' })
    expect(run({ path: join(home, '.gitconfig') })).toEqual({ error: 'forbidden_path' })
    expect(run({ path: join(other, 'file.txt') })).toEqual({ error: 'forbidden_path' })
    expect(run({ path: join(home, 'recordings', 'box1.mp4'), sessionId: undefined })).toEqual({
      error: 'forbidden_path',
    })
    // A non-dot link to a dot-entry is refused by where it resolves.
    await symlink(join(home, '.aws', 'credentials'), join(home, 'creds'))
    expect(run({ path: join(home, 'creds') })).toEqual({ error: 'forbidden_path' })
    // A home that is itself a link is not followed.
    const outside = join(root, 'outside')

    await mkdir(outside)
    await writeFile(join(outside, 'secret'), 'private')
    await rm(home, { recursive: true })
    await symlink(outside, home)
    expect(run({ path: join(home, 'secret') })).toEqual({ error: 'forbidden_path' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a file too large to preview is sized, then uploaded whole to the given URL', async () => {
  const root = await mkdtemp(join(tmpdir(), 'runtime-upload-'))
  const bytes = Buffer.alloc(800 * 1024, 7)
  let received: Buffer | undefined
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (request.method !== 'PUT') return new Response(null, { status: 405 })
      received = Buffer.from(await request.arrayBuffer())

      return new Response(null, { status: 200 })
    },
  })

  try {
    await writeFile(join(root, 'clip.mp4'), bytes)
    // Asynchronous, so the test server can answer the upload meanwhile.
    const run = async (params: Record<string, unknown>) => {
      const child = Bun.spawn(['node', '--input-type=module', '-e', RUNTIME_FILE_PROGRAM], {
        stdin: new Blob([JSON.stringify({ path: 'clip.mp4', workspace: root, ...params })]),
      })

      return JSON.parse(await new Response(child.stdout).text()) as unknown
    }
    const url = `http://127.0.0.1:${String(server.port)}/upload`

    expect(await run({})).toEqual({ error: 'file_too_large' })
    expect(await run({ action: 'stat' })).toEqual({ name: 'clip.mp4', size: bytes.length })
    expect(await run({ action: 'upload', url, size: bytes.length - 1 })).toEqual({
      error: 'file_read_failed',
    })
    expect(received).toBeUndefined()
    // A file that grew after it was sized is refused, not read past the admitted size.
    await writeFile(join(root, 'clip.mp4'), Buffer.concat([bytes, Buffer.alloc(1024)]))
    expect(await run({ action: 'upload', url, size: bytes.length })).toEqual({
      error: 'file_read_failed',
    })
    expect(received).toBeUndefined()
    await writeFile(join(root, 'clip.mp4'), bytes)
    expect(await run({ action: 'upload', url, size: bytes.length })).toEqual({
      name: 'clip.mp4',
      size: bytes.length,
    })
    expect(received?.equals(bytes)).toBe(true)
  } finally {
    await server.stop(true)
    await rm(root, { recursive: true, force: true })
  }
})

// A cloud runtime keeps the secure input card's values under /tmp, outside the workspace.
test('a saved secret under /tmp is read only when the read asks for one', async () => {
  const root = await mkdtemp(join(tmpdir(), 'runtime-secret-workspace-'))
  // eslint-disable-next-line sonarjs/publicly-writable-directories -- The fixed place a cloud runtime keeps them; mkdtemp makes a private directory.
  const dir = await mkdtemp('/tmp/nuphos-secret-')
  // eslint-disable-next-line sonarjs/publicly-writable-directories -- A sibling the program must refuse; mkdtemp makes a private directory.
  const other = await mkdtemp('/tmp/nuphos-attachments-')

  try {
    await mkdir(join(dir, '0'))
    await mkdir(join(other, '0'))
    await writeFile(join(dir, '0', 'NATIONAL_ID'), 'a synthetic value')
    await writeFile(join(other, '0', 'NATIONAL_ID'), 'not a secret')
    const read = (path: string, patch: Record<string, unknown> = {}) =>
      JSON.parse(
        // eslint-disable-next-line sonarjs/no-os-command-from-path -- Uses the installed Node interpreter without a shell.
        execFileSync('node', ['--input-type=module', '-e', RUNTIME_FILE_PROGRAM], {
          input: JSON.stringify({ path, workspace: root, action: 'read', ...patch }),
          env: { PATH: process.env.PATH },
          encoding: 'utf8',
          timeout: 5000,
        }),
      ) as { data?: string; error?: string }
    const saved = join(dir, '0', 'NATIONAL_ID')

    expect(Buffer.from(read(saved, { secret: true }).data ?? '', 'base64').toString()).toBe(
      'a synthetic value',
    )
    // An agent host without the runtime image's workspace directory can have one read too.
    expect(read(saved, { secret: true, workspace: join(root, 'absent') }).data).toBeDefined()
    expect(read(saved, { workspace: join(root, 'absent') }).error).toBe('file_not_found')
    // The file preview never asks for one, so it still cannot leave the workspace.
    expect(read(saved).error).toBe('forbidden_path')
    expect(read(saved, { secret: true, action: 'stat' }).error).toBe('forbidden_path')
    expect(read(join(other, '0', 'NATIONAL_ID'), { secret: true }).error).toBe('forbidden_path')
    expect(read('/etc/hostname', { secret: true }).error).toBe('forbidden_path')
    expect(read(dir, { secret: true, action: 'list' }).error).toBe('forbidden_path')
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(dir, { recursive: true, force: true })
    await rm(other, { recursive: true, force: true })
  }
})

test('Antigravity artifacts and local shim session homes are scoped to their conversation and support owner identification', async () => {
  const userDir = await mkdtemp(join(tmpdir(), 'runtime-agy-'))
  const workspace = join(userDir, 'workspace')
  const agyHome = join(userDir, 'antigravity-home')
  const agyCli = join(agyHome, '.gemini', 'antigravity-cli')
  const ownBrain = join(agyCli, 'brain', 'agy-conv-own')
  const otherBrain = join(agyCli, 'brain', 'agy-conv-other')
  const forgedBrain = join(agyCli, 'brain', 'agy-conv-forged')
  const ownShimHome = join(
    agyHome,
    '.nuphos',
    'session-homes',
    `${createHash('sha256').update('sess-own').digest('hex')}.g-2`,
  )
  const otherShimHome = join(
    agyHome,
    '.nuphos',
    'session-homes',
    createHash('sha256').update('sess-other').digest('hex'),
  )
  const spoofedHome = join(
    agyHome,
    '.nuphos',
    'session-homes',
    createHash('sha256').update('sess-spoofed').digest('hex'),
  )
  const openabDir = join(userDir, 'openab-home-antigravity', '.openab')

  try {
    await mkdir(workspace, { recursive: true })
    await mkdir(join(ownBrain, '.system_generated'), { recursive: true })
    await mkdir(otherBrain, { recursive: true })
    await mkdir(forgedBrain, { recursive: true })
    await mkdir(ownShimHome, { recursive: true })
    await mkdir(otherShimHome, { recursive: true })
    await mkdir(spoofedHome, { recursive: true })
    await mkdir(openabDir, { recursive: true })

    await writeFile(join(workspace, 'ws.md'), 'workspace')
    await writeFile(join(agyCli, 'antigravity-oauth-token'), 'oauth-secret')
    await writeFile(join(agyCli, 'settings.json'), '{}')
    await writeFile(join(ownBrain, 'report.md'), 'own artifact')
    await writeFile(join(ownBrain, '.system_generated', 'trace.log'), 'internal')
    await writeFile(join(otherBrain, 'summary.md'), 'other artifact')
    // A forged marker inside the agent-writable brain tree must never grant access.
    await writeFile(join(forgedBrain, '.nuphos-session-id'), 'sess-own\n')
    await writeFile(join(forgedBrain, 'forged.md'), 'forged artifact')
    await writeFile(
      join(openabDir, 'thread_map.json'),
      JSON.stringify({
        'acp:acp_1111': 'agy-conv-own',
        'acp:acp_2222': 'agy-conv-other',
      }),
    )
    await writeFile(join(ownShimHome, '.nuphos-session-id'), 'sess-own\n')
    await writeFile(join(ownShimHome, 'note.txt'), 'shim home file')
    await writeFile(join(otherShimHome, '.nuphos-session-id'), 'sess-other\n')
    await writeFile(join(otherShimHome, 'shared.md'), 'other home file')
    // Mismatched hash vs marker must never be trusted.
    await writeFile(join(spoofedHome, '.nuphos-session-id'), 'sess-own\n')
    await writeFile(join(spoofedHome, 'secret.md'), 'spoofed')
    await symlink(join(agyCli, 'antigravity-oauth-token'), join(ownBrain, 'leak.md'))

    const run = (params: Record<string, unknown>) =>
      JSON.parse(
        // eslint-disable-next-line sonarjs/no-os-command-from-path -- Runs the installed Node interpreter against synthetic temporary files, without a shell.
        execFileSync('node', ['--input-type=module', '-e', RUNTIME_FILE_PROGRAM], {
          input: JSON.stringify({
            workspace,
            sessionId: 'sess-own',
            openabSessionId: 'sess_1111',
            ...params,
          }),
          env: { PATH: process.env.PATH, HOME: userDir },
          encoding: 'utf8',
          timeout: 5000,
        }),
      )

    // Own Antigravity artifact is readable via thread_map.json; dot-entries, OAuth token, settings, symlink escapes, and forged brain markers are refused.
    expect(Buffer.from(run({ path: join(ownBrain, 'report.md') }).data, 'base64').toString()).toBe(
      'own artifact',
    )
    expect(run({ path: join(ownBrain, '.system_generated', 'trace.log') }).error).toBe(
      'forbidden_path',
    )
    expect(run({ path: join(agyCli, 'antigravity-oauth-token') }).error).toBe('forbidden_path')
    expect(run({ path: join(agyCli, 'settings.json') }).error).toBe('forbidden_path')
    expect(run({ path: join(ownBrain, 'leak.md') }).error).toBe('forbidden_path')
    expect(run({ path: join(forgedBrain, 'forged.md') }).error).toBe('forbidden_path')
    expect(
      run({ path: join(forgedBrain, 'forged.md'), identifyCrossConversation: true }).error,
    ).toBe('forbidden_path')

    // Local shim session home requires an exact epoch match (epoch 0 never matches .g-2).
    expect(run({ path: join(ownShimHome, 'note.txt'), sessionHomeEpoch: 0 }).error).toBe(
      'forbidden_path',
    )
    expect(
      Buffer.from(
        run({ path: join(ownShimHome, 'note.txt'), sessionHomeEpoch: 2 }).data,
        'base64',
      ).toString(),
    ).toBe('shim home file')

    // allowWorkspace: false blocks workspace files while keeping own artifacts readable.
    expect(run({ path: '/workspace/ws.md', allowWorkspace: false }).error).toBe('forbidden_path')
    expect(run({ path: join(ownBrain, 'report.md'), allowWorkspace: false }).name).toBe('report.md')

    // Cross-conversation identification returns only the owning id (never file contents).
    expect(run({ path: join(otherBrain, 'summary.md') }).error).toBe('forbidden_path')
    expect(run({ path: join(otherBrain, 'summary.md'), identifyCrossConversation: true })).toEqual({
      error: 'cross_conversation_owner',
      ownerOpenabSessionId: 'sess_2222',
    })
    expect(
      run({ path: join(otherShimHome, 'shared.md'), identifyCrossConversation: true }),
    ).toEqual({
      error: 'cross_conversation_owner',
      ownerSessionId: 'sess-other',
    })
    expect(
      run({ path: join(spoofedHome, 'secret.md'), identifyCrossConversation: true }).error,
    ).toBe('forbidden_path')
    expect(
      run({ path: join(agyCli, 'antigravity-oauth-token'), identifyCrossConversation: true }).error,
    ).toBe('forbidden_path')
  } finally {
    await rm(userDir, { recursive: true, force: true })
  }
})
