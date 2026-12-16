import { createHmac } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { E2E_JWT_SECRET } from './slack-stub.ts'

const setupScript = resolve(
  import.meta.dirname,
  '../../apps/backend/src/lib/agent/builtin-skills/skills/github/scripts/setup-credentials.sh',
)

const b64url = (value: string) => Buffer.from(value, 'utf8').toString('base64url')

export function signConversationToken(userId: string, sid: string, tid: string, ori: string) {
  const iat = Math.floor(Date.now() / 1000)
  const head = b64url('{"alg":"HS256","typ":"JWT"}')
  const claims = {
    aud: 'nuphos-preview-mcp',
    sub: userId,
    own: userId,
    sid,
    tid,
    ori,
    iat,
    exp: iat + 3600,
  }
  const body = b64url(JSON.stringify(claims))
  const sig = createHmac('sha256', E2E_JWT_SECRET).update(`${head}.${body}`).digest('base64url')

  return `${head}.${body}.${sig}`
}

export async function runGithubSetup(
  apiUrl: string,
  teamId: string,
  token: string,
  args: string[],
) {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-gh-setup-'))
  const bin = join(dir, 'bin')
  const creds = join(dir, 'creds')

  mkdirSync(bin)
  mkdirSync(creds)
  writeFileSync(join(creds, 'NUPHOS_TOKEN'), token)
  writeFileSync(
    join(bin, 'gh'),
    '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "gh version 2.0.0"; fi\nexit 0\n',
  )
  chmodSync(join(bin, 'gh'), 0o755)
  try {
    const child = Bun.spawn(['bash', setupScript, teamId, ...args], {
      env: {
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        HOME: dir,
        GH_CONFIG_DIR: join(dir, 'gh'),
        OPENAB_CREDENTIALS_DIR: creds,
        NUPHOS_BACKEND_URL: apiUrl,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])

    return { code, stdout, stderr }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
