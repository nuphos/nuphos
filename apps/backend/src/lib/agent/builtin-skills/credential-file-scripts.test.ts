import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, test } from 'bun:test'

import { getBuiltinSkillsDirectory } from '@/lib/agent/skill-store/inject'

const skills = getBuiltinSkillsDirectory()

function jwt(secret: string) {
  const payload = Buffer.from(JSON.stringify({ ori: 'http://backend.invalid' })).toString(
    'base64url',
  )

  return `header.${payload}.${secret}`
}

// Records every argument (also to CURL_ARGV) and every --config or -H @file
// curl receives, then fails the call.
const fakeCurl = `#!/usr/bin/env bash
prev=
for arg in "$@"; do
  printf '%s\\n' "$arg" | tee -a "$CURL_ARGV" >>"$CURL_CAPTURE"
  if [[ "$prev" == --config ]]; then cat "$arg" >>"$CURL_CAPTURE"; fi
  if [[ "$prev" == -H && "$arg" == @* ]]; then cat "\${arg#@}" >>"$CURL_CAPTURE"; fi
  prev=$arg
done
exit 22
`

async function capturedAuthorization(script: string[], stdin = '', revoked = false) {
  const dir = mkdtempSync(join(tmpdir(), 'nuphos-credential-scripts-'))
  const bin = join(dir, 'bin')
  const credentials = join(dir, 'credentials')
  const capture = join(dir, 'capture')
  const argv = join(dir, 'argv')

  Bun.spawnSync(['mkdir', '-p', bin, credentials])
  writeFileSync(join(bin, 'curl'), fakeCurl)
  chmodSync(join(bin, 'curl'), 0o755)
  writeFileSync(capture, '')
  writeFileSync(argv, '')
  if (!revoked) {
    writeFileSync(join(credentials, 'NUPHOS_TOKEN'), jwt('fresh'))
  }
  const child = Bun.spawn(['bash', ...script], {
    env: {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      HOME: dir,
      CURL_CAPTURE: capture,
      CURL_ARGV: argv,
      OPENAB_CREDENTIALS_DIR: credentials,
      NUPHOS_TOKEN: jwt('stale'),
      NUPHOS_BACKEND_URL: 'http://backend.invalid',
      NUPHOS_SESSION_ID: 'session',
    },
    stdin: new Blob([stdin]),
    stdout: 'ignore',
    stderr: 'ignore',
  })

  await child.exited

  return { captured: readFileSync(capture, 'utf8'), argv: readFileSync(argv, 'utf8') }
}

describe('skill scripts prefer the per-turn credential file over the spawn-time env', () => {
  const cases: [string, string[], string?][] = [
    ['Nuphos API helper', [join(skills, '_runtime/scripts/nuphos-api.sh'), 'GET', '/teams']],
    [
      'file transfer',
      [join(skills, 'file-transfer/scripts/transfer-pull.sh'), 'team', 'group', 'out'],
    ],
    ['credential setup', [join(skills, 'aws/scripts/setup-credentials.sh'), 'team', 'account']],
    [
      'PostHog credential setup',
      [join(skills, 'posthog/scripts/setup-credentials.sh'), 'team', 'integration'],
    ],
  ]

  for (const [name, script, stdin] of cases) {
    test(name, async () => {
      const { captured, argv } = await capturedAuthorization(script, stdin)

      expect(captured).toContain(`Bearer ${jwt('fresh')}`)
      expect(captured).not.toContain('stale')
      // The bearer never appears in a process's argument list.
      expect(argv).not.toContain(jwt('fresh'))
    })

    test(`${name} never falls back to a revoked token`, async () => {
      expect((await capturedAuthorization(script, stdin, true)).captured).not.toContain('stale')
    })
  }
})

test('no skill script or doc passes a bearer token as a curl argument', () => {
  const offenders = Array.from(new Bun.Glob('**/*.{sh,md}').scanSync(skills)).filter((file) =>
    /(?:-H|--headers)\s+"Authorization(?:: |=)Bearer \$/u.test(
      readFileSync(join(skills, file), 'utf8'),
    ),
  )

  expect(offenders).toEqual([])
})

const tokenLookupScripts = [
  'asana',
  'betterstack',
  'jira',
  'linear',
  'notion',
  'plaud',
  'posthog',
  'resend',
  'sentry',
  'upstash',
].map((skill) => join(skills, skill, 'scripts/setup-credentials.sh'))

async function authorizationWithEnv(
  script: string,
  env: Record<string, string | undefined>,
  args = ['team', 'binding'],
) {
  const dir = mkdtempSync(join(tmpdir(), 'nuphos-token-lookup-'))
  const bin = join(dir, 'bin')
  const capture = join(dir, 'capture')

  Bun.spawnSync(['mkdir', '-p', bin, join(dir, '.config/nuphos')])
  writeFileSync(join(bin, 'curl'), fakeCurl)
  chmodSync(join(bin, 'curl'), 0o755)
  writeFileSync(capture, '')
  // The account's full session token, which scripts must never pick up.
  writeFileSync(join(dir, '.config/nuphos/cli.yaml'), `token: ${jwt('session')}\n`)
  writeFileSync(join(dir, '.config/nuphos/desktop.yaml'), `token: ${jwt('session')}\n`)
  const variables = {
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    HOME: dir,
    CURL_CAPTURE: capture,
    CURL_ARGV: join(dir, 'argv'),
    NUPHOS_BACKEND_URL: 'http://backend.invalid',
    ...env,
  }
  const child = Bun.spawn(['bash', script, ...args], {
    env: Object.fromEntries(Object.entries(variables).filter(([, value]) => value !== undefined)),
    stdout: 'ignore',
    stderr: 'pipe',
  })
  const stderr = await new Response(child.stderr).text()
  const code = await child.exited

  return { captured: readFileSync(capture, 'utf8'), stderr, code }
}

describe('builtin setup scripts share one Nuphos token lookup', () => {
  for (const script of tokenLookupScripts) {
    const name = script.slice(skills.length + 1)

    test(`${name} sources the shared lookup`, () => {
      expect(readFileSync(script, 'utf8')).toContain(
        'source "$script_dir/../../_runtime/scripts/nuphos-token.sh"',
      )
    })

    test(`${name} uses NUPHOS_TOKEN without a credentials directory`, async () => {
      const { captured } = await authorizationWithEnv(script, { NUPHOS_TOKEN: jwt('env') })

      expect(captured).toContain(`Bearer ${jwt('env')}`)
      expect(captured).not.toContain('session')
    })

    test(`${name} never reads the local session token`, async () => {
      const { captured, stderr, code } = await authorizationWithEnv(script, {})

      expect(code).toBe(1)
      expect(captured).toBe('')
      expect(stderr).toContain('Nuphos authorization is unavailable')
    })
  }
})

test('no skill script reads the session token from ~/.config/nuphos', () => {
  const offenders = Array.from(new Bun.Glob('**/*.sh').scanSync(skills)).filter((file) =>
    /\.config\/nuphos\/|"nuphos" \/ name|read_local_nuphos_token/u.test(
      // Comments may mention the file; only code is checked.
      readFileSync(join(skills, file), 'utf8').replace(/^\s*#.*$/gmu, ''),
    ),
  )

  expect(offenders).toEqual([])
})

describe('skill scripts call only the backend the runtime names', () => {
  const scripts: [string, string[]][] = [
    ...tokenLookupScripts.map((script): [string, string[]] => [script, ['team', 'binding']]),
    [join(skills, 'aws/scripts/setup-credentials.sh'), ['team', 'account']],
    [join(skills, 'posthog/scripts/setup-credentials.sh'), ['team', 'integration']],
    [join(skills, 'file-transfer/scripts/transfer-pull.sh'), ['team', 'group', 'out']],
  ]

  for (const [script, args] of scripts) {
    const name = script.slice(skills.length + 1)

    test(`${name} stops without NUPHOS_BACKEND_URL`, async () => {
      const { captured, stderr, code } = await authorizationWithEnv(
        script,
        { NUPHOS_TOKEN: jwt('env'), NUPHOS_SESSION_ID: 'session', NUPHOS_BACKEND_URL: undefined },
        args,
      )

      // No URL reached curl, so no request was sent anywhere.
      expect(captured.match(/https?:\/\/\S+/gu) ?? []).toEqual([])
      expect(captured).toBe('')
      expect(code).not.toBe(0)
      expect(stderr).toContain('NUPHOS_BACKEND_URL is not set')
    })
  }

  test('NUPHOS_API_URL still names the backend where it did before', async () => {
    const { captured } = await authorizationWithEnv(
      join(skills, 'notion/scripts/setup-credentials.sh'),
      {
        NUPHOS_TOKEN: jwt('env'),
        NUPHOS_BACKEND_URL: undefined,
        NUPHOS_API_URL: 'http://alias.invalid',
      },
    )

    expect(captured).toContain('http://alias.invalid/')
  })
})

test('no skill falls back to a fixed backend origin', () => {
  const offenders = Array.from(new Bun.Glob('**/*.{sh,md,py,mjs}').scanSync(skills)).filter(
    (file) =>
      /NUPHOS_(BACKEND|API)_URL:-https?:|NUPHOS_BACKEND_URL["'], ["']https?:|NUPHOS_BACKEND_URL \|\| ["']https?:/u.test(
        readFileSync(join(skills, file), 'utf8'),
      ),
  )

  expect(offenders).toEqual([])
})
