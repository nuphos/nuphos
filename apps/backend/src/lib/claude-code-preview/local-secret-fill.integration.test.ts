// The secure input card's values on a Desktop local runtime, end to end with
// synthetic values: the real attachment job saves them, `fill` accepts the paths
// it printed, and the real file program reads them back and nothing else.
import { mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, expect, test } from 'bun:test'

import { LocalAttachmentStream } from '../../../../desktop/electron/main/local-runtime/attachment-stream.ts'
import { LocalFileStream } from '../../../../desktop/electron/main/local-runtime/file-stream.ts'

import { fillProblem } from './preview-tools/local-browser-fill'

const program = fileURLToPath(new URL('./attachment-job.mjs', import.meta.url))
const VALUES = { EMAIL: 'someone@synthetic.example', PASSWORD: 'a synthetic pass phrase' }
let workspace = ''
let paths: Record<keyof typeof VALUES, string>

/** One answer from a Desktop stream, as the device tunnel would carry it. */
const ask = <T>(stream: LocalAttachmentStream | LocalFileStream, request: unknown) =>
  new Promise<T>((resolve, reject) => {
    stream.addEventListener('open', () => stream.send(JSON.stringify(request)))
    stream.addEventListener('message', ({ data }) => resolve(JSON.parse(String(data)) as T))
    stream.addEventListener('close', () => reject(new Error('closed without a result')))
  })

/** What `putConversationSecret` does on a computer: one field, one batch, the value inline. */
async function save(name: string, value: string) {
  const bytes = Buffer.from(value, 'utf8')
  const url = `data:application/octet-stream;base64,${bytes.toString('base64')}`
  const result = await ask<{ paths: string[] }>(new LocalAttachmentStream(workspace, program), {
    files: [{ name, url, size: bytes.length }],
    secret: true,
  })

  return result.paths[0]!
}

/** What `readSavedSecret` asks the computer for. */
const readSecret = (path: string) =>
  ask<{ data?: string; error?: string }>(new LocalFileStream(workspace), {
    path,
    action: 'read',
    secret: true,
    sessionId: 'conv-session',
  })

const fields = (...saved: string[]) => saved.map((path) => ({ selector: '#input', path }))

beforeAll(async () => {
  // A space, as in `Application Support`, where Desktop keeps its workspaces.
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'local secret space ')))
  paths = {
    EMAIL: await save('EMAIL', VALUES.EMAIL),
    PASSWORD: await save('PASSWORD', VALUES.PASSWORD),
  }
})

afterAll(() => rm(workspace, { recursive: true, force: true }))

test('both fields of a card are accepted and read back exactly as they were saved', async () => {
  for (const name of ['EMAIL', 'PASSWORD'] as const) {
    const [root, batch, index, file] = relative(workspace, paths[name]).split(sep)

    expect([root, index, file]).toEqual(['.nuphos-attachments', '0', name])
    expect(batch).toStartWith('nuphos-secret-')
    expect(fillProblem(fields(paths[name]))).toBeUndefined()
    const { data } = await readSecret(paths[name])

    expect(Buffer.from(data ?? '', 'base64').toString()).toBe(VALUES[name])
  }
  expect(paths.EMAIL).not.toBe(paths.PASSWORD)
  expect(fillProblem(fields(paths.EMAIL, paths.PASSWORD))).toBeUndefined()
})

test('ordinary file operations cannot open a saved field', async () => {
  for (const action of ['read', 'stat', 'upload', 'list']) {
    const result = await ask<{ error?: string }>(new LocalFileStream(workspace), {
      path: action === 'list' ? dirname(paths.EMAIL) : paths.EMAIL,
      action,
    })

    expect(result.error).toBe('forbidden_path')
  }
})

test('a file the card did not save is refused, by its path and again on the computer', async () => {
  const batch = dirname(dirname(paths.EMAIL))
  const other = join(workspace, '.env')

  await writeFile(other, 'NOT_FOR_A_PAGE=1')
  await writeFile(join(batch, 'loose'), 'beside a saved value')
  const refused = [
    other,
    join(batch, 'loose'),
    // Steps back out of a saved file's own folder.
    `${paths.EMAIL}${sep}..${sep}..${sep}..${sep}..${sep}.env`,
    `${batch}${sep}0${sep}..`,
    // Not a batch the attachment job makes.
    join(workspace, '.nuphos-attachments', 'elsewhere', '0', 'EMAIL'),
    join(workspace, 'nuphos-attachments-x', '0', 'EMAIL'),
  ]

  for (const path of refused) expect(fillProblem(fields(path))).toBeDefined()
  // One bad path refuses the whole call, whatever else it names.
  expect(fillProblem(fields(paths.EMAIL, other))).toBeDefined()
  expect((await readSecret(other)).error).toBe('forbidden_path')
  expect((await readSecret(join(batch, 'loose'))).error).toBe('forbidden_path')
  expect((await readSecret(refused[2]!)).error).toBe('forbidden_path')
})

test('a link in place of a saved value never leads the read to another file', async () => {
  const other = join(workspace, 'notes.txt')
  const folder = dirname(paths.PASSWORD)

  await writeFile(other, 'not a saved value')
  await rm(paths.PASSWORD)
  await symlink(other, paths.PASSWORD)
  // The path still has a saved file's shape, so only the computer can tell.
  expect(fillProblem(fields(paths.PASSWORD))).toBeUndefined()
  expect((await readSecret(paths.PASSWORD)).error).toBe('forbidden_path')
  expect(await readdir(folder)).toEqual(['PASSWORD'])
  // The same file read as a preview is still an ordinary workspace file.
  const preview = await ask<{ data?: string }>(new LocalFileStream(workspace), {
    path: other,
    action: 'read',
  })

  expect(Buffer.from(preview.data ?? '', 'base64').toString()).toBe('not a saved value')
})

test('a link to another saved value is refused', async () => {
  const linked = await save('LINKED', 'temporary synthetic value')

  await rm(linked)
  await symlink(paths.EMAIL, linked)

  expect((await readSecret(linked)).error).toBe('forbidden_path')
})

test('a saved path from a different workspace is refused by the file stream', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'other workspace ')))

  try {
    const result = await ask<{ error?: string }>(new LocalFileStream(root), {
      path: paths.EMAIL,
      action: 'read',
      secret: true,
    })

    expect(result.error).toBe('forbidden_path')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
