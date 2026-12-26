import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { afterAll, describe, expect, test } from 'bun:test'

import { getBuiltinSkillsDirectory } from '@/lib/agent/skill-store/inject'

// What Git Bash on Windows cannot do, checked for real when this runs on Windows.
const skills = getBuiltinSkillsDirectory().replaceAll('\\', '/')
const guard = join(import.meta.dir, '../../../../../runtime/image/runtime-guard.sh')

const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch: (request) =>
    Response.json({ authorization: request.headers.get('authorization'), name: '✓ 測試' }),
})

afterAll(() => server.stop(true))

const origin = `http://127.0.0.1:${server.port}`
const token = `h.${Buffer.from(JSON.stringify({ ori: origin })).toString('base64url')}.s`

async function bash(script: string, env: Record<string, string> = {}) {
  const child = Bun.spawn(['bash', '-c', script], {
    env: { ...process.env, NUPHOS_TOKEN: token, OPENAB_CREDENTIALS_DIR: '', ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])

  return { stdout, stderr, code }
}

/** A PATH whose `python3` behaves like the Microsoft Store alias. */
function storeAlias(names: string[]) {
  const dir = join(mkdtempSync(join(tmpdir(), 'nuphos-store-alias-')), 'WindowsApps')

  mkdirSync(dir)
  for (const name of names) {
    writeFileSync(join(dir, name), '#!/bin/sh\nexit 49\n')
    chmodSync(join(dir, name), 0o755)
  }

  return `${dir}${delimiter}${process.env.PATH ?? ''}`
}

/** The same PATH with a working `python` ahead of it, as a python.org install has. */
function withPython(path: string) {
  const real = (Bun.which('python3') ?? Bun.which('python'))!.replaceAll('\\', '/')
  const [dir] = path.split(delimiter)

  writeFileSync(join(dir!, 'python'), `#!/bin/sh\nexec "${real}" "$@"\n`)
  chmodSync(join(dir!, 'python'), 0o755)

  return path
}

describe('bundled skill scripts on a Windows computer', () => {
  test('never hand curl a process substitution, which Windows curl cannot open', async () => {
    const offenders: string[] = []

    for await (const file of new Bun.Glob('**/*.{sh,md}').scan(skills)) {
      if ((await Bun.file(join(skills, file)).text()).includes('@<(')) offenders.push(file)
    }

    expect(offenders).toEqual([])
  })

  test('the Nuphos API helper sends the token and prints non-ASCII replies', async () => {
    const result = await bash(
      `. "$GUARD"; bash "${skills}/_runtime/scripts/nuphos-api.sh" GET /teams`,
      { GUARD: guard },
    )

    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toEqual({
      authorization: `Bearer ${token}`,
      name: '✓ 測試',
    })
  })

  test('a SKILL.md helper sends the token and leaves stdin to the request body', async () => {
    const markdown = readFileSync(join(skills, 'nuphos-api/SKILL.md'), 'utf8')
    const helper = markdown.split('\n').find((line) => line.startsWith('ac()'))!
    const result = await bash(`${helper}\necho '{}' | ac /teams -X POST --data-binary @-`, {
      NUPHOS_BACKEND_URL: origin,
    })

    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout).authorization).toBe(`Bearer ${token}`)
  })

  // OSTYPE is what Git Bash reports; setting it runs the Windows branch on any system.
  test('python3 skips the Microsoft Store alias, also in child scripts', async () => {
    const result = await bash(
      `OSTYPE=msys; . "$GUARD"; bash -c 'python3 -c "print(1 + 1)"'`,
      { GUARD: guard, PATH: withPython(storeAlias(['python3'])) },
    )

    expect(result.stdout.trim()).toBe('2')
  })

  test('python3 says what to install when there is no Python', async () => {
    const result = await bash('OSTYPE=msys; . "$GUARD"; python3 -c 1', {
      GUARD: guard,
      PATH: storeAlias(['python3', 'python', 'py']),
    })

    expect(result.code).toBe(127)
    expect(result.stderr).toContain('no working Python 3 found')
  })
})
