import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, test } from 'bun:test'

import { getBuiltinSkillsDirectory } from '@/lib/agent/skill-store/inject'

const skillsDir = getBuiltinSkillsDirectory()
const skillDocPath = join(skillsDir, 'monid/SKILL.md')
const scriptPath = join(skillsDir, 'monid/scripts/monid-api.sh')

const dirs: string[] = []

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'nuphos-monid-skill-'))

  dirs.push(dir)

  return dir
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true })
  }
})

describe('monid built-in skill (Vault key precedence & managed proxy)', () => {
  test('documents own Vault key precedence over managed budget and keeps description <= 100 chars', () => {
    const doc = readFileSync(skillDocPath, 'utf8')
    const desc = doc.match(/^description:\s*"([^"]+)"/m)?.[1] ?? ''

    expect(desc.length).toBeGreaterThan(0)
    expect(desc.length).toBeLessThanOrEqual(100)
    expect(doc).toContain('MONID_KEY_FILE')
    expect(doc).toContain('vault_get')
    expect(doc).toContain('always use it instead of')
  })

  test('MONID_KEY_FILE calls Monid upstream directly with bearer header and strips newlines', async () => {
    const seen: { method: string; path: string; auth: string | null; body: string }[] = []
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)

        seen.push({
          method: req.method,
          path: url.pathname,
          auth: req.headers.get('authorization'),
          body: await req.text(),
        })

        return Response.json({ ok: true, mode: 'direct' })
      },
    })

    try {
      const dir = makeTempDir()
      const keyFile = join(dir, 'monid.key')

      writeFileSync(keyFile, 'monid_test_secret_value\n', { mode: 0o600 })

      const post = Bun.spawn(
        ['bash', scriptPath, 'team-123', 'POST', '/v1/discover/endpoints', '{"q":"weather"}'],
        {
          env: {
            ...process.env,
            MONID_KEY_FILE: keyFile,
            MONID_UPSTREAM_URL: `http://127.0.0.1:${String(server.port)}`,
          },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      )

      expect(await post.exited).toBe(0)
      expect(JSON.parse(await new Response(post.stdout).text())).toEqual({
        ok: true,
        mode: 'direct',
      })
      expect(seen[0]).toEqual({
        method: 'POST',
        path: '/v1/discover/endpoints',
        auth: 'Bearer monid_test_secret_value',
        body: '{"q":"weather"}',
      })

      // /usage is only for the managed proxy and must be refused in direct Vault-key mode.
      const usage = Bun.spawn(['bash', scriptPath, 'team-123', 'GET', '/usage'], {
        env: {
          ...process.env,
          MONID_KEY_FILE: keyFile,
          MONID_UPSTREAM_URL: `http://127.0.0.1:${String(server.port)}`,
        },
        stdout: 'pipe',
        stderr: 'pipe',
      })

      expect(await usage.exited).toBe(2)
      expect(await new Response(usage.stderr).text()).toContain('/v1/')
    } finally {
      server.stop(true)
    }
  })

  test('never passes the Vault API key in curl command-line arguments', () => {
    const dir = makeTempDir()
    const bin = join(dir, 'bin')
    const argvFile = join(dir, 'argv')
    const keyFile = join(dir, 'monid.key')

    Bun.spawnSync(['mkdir', '-p', bin])
    writeFileSync(keyFile, 'monid_never_on_argv_999', { mode: 0o600 })
    writeFileSync(
      join(bin, 'curl'),
      `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${argvFile}"\nexit 0\n`,
    )
    chmodSync(join(bin, 'curl'), 0o755)

    const res = Bun.spawnSync(['bash', scriptPath, 'team-123', 'GET', '/v1/runs'], {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        MONID_KEY_FILE: keyFile,
        MONID_UPSTREAM_URL: 'http://127.0.0.1:1',
      },
    })

    expect(res.exitCode).toBe(0)
    expect(readFileSync(argvFile, 'utf8')).not.toContain('monid_never_on_argv_999')
  })

  test('falls back to managed proxy route when MONID_KEY_FILE is unset', async () => {
    const seen: { method: string; path: string; auth: string | null }[] = []
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url)

        seen.push({ method: req.method, path: url.pathname, auth: req.headers.get('authorization') })

        return Response.json({ includedUsd: 5, spentUsd: 0.42 })
      },
    })

    try {
      const dir = makeTempDir()
      const env = { ...process.env }

      delete env.MONID_KEY_FILE
      delete env.OPENAB_CREDENTIALS_DIR
      const origin = `http://127.0.0.1:${String(server.port)}`
      const payload = Buffer.from(JSON.stringify({ ori: origin })).toString('base64url')
      const token = `header.${payload}.sig`
      const res = Bun.spawn(['bash', scriptPath, 'team-123', 'GET', '/usage'], {
        env: {
          ...env,
          HOME: dir,
          NUPHOS_BACKEND_URL: origin,
          NUPHOS_TOKEN: token,
        },
        stdout: 'pipe',
        stderr: 'pipe',
      })

      expect(await res.exited).toBe(0)
      expect(seen[0]).toEqual({
        method: 'GET',
        path: '/teams/team-123/monid/usage',
        auth: `Bearer ${token}`,
      })
    } finally {
      server.stop(true)
    }
  })
})
