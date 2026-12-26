import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { getBuiltinSkillsDirectory } from '@/lib/agent/skill-store/inject'

const skillPath = join(getBuiltinSkillsDirectory(), 'teable', 'SKILL.md')

interface RecordedRequest {
  method: string
  path: string
  query: string
  authorization: string | null
  contentType: string | null
  body: string
}

let server: ReturnType<typeof Bun.serve>
let requests: RecordedRequest[] = []

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      const body = await req.text()
      const authorization = req.headers.get('authorization')

      requests.push({
        method: req.method,
        path: url.pathname,
        query: url.search,
        authorization,
        contentType: req.headers.get('content-type'),
        body,
      })

      if (authorization === 'Bearer teable-readonly-token' && req.method !== 'GET') {
        return Response.json({ message: 'Forbidden: read-only token' }, { status: 403 })
      }

      return Response.json({ ok: true })
    },
  })
})

afterAll(() => {
  server.stop(true)
})

function extractHelperCode(markdown: string): string {
  const match = markdown.match(/tb\(\) \(\n[\s\S]*?\n\)\n\ntb_write\(\) \(\n[\s\S]*?\n\)/)

  if (!match) {
    throw new Error('Could not find tb() and tb_write() helper definitions in teable SKILL.md')
  }

  return match[0]
}

async function runBash(
  script: string,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(['bash', '-c', script], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])

  return { exitCode, stdout, stderr }
}

describe('teable skill', () => {
  test('documented tb and tb_write helpers send Bearer token from file across read and write methods', async () => {
    const content = readFileSync(skillPath, 'utf8')
    const helpers = extractHelperCode(content)
    const dir = mkdtempSync(join(tmpdir(), 'nuphos-teable-skill-'))
    const tokenFile = join(dir, 'token')

    writeFileSync(tokenFile, 'teable-edit-token')
    chmodSync(tokenFile, 0o600)
    requests = []

    try {
      const script = [
        'set -euo pipefail',
        `TOKEN_FILE=${JSON.stringify(tokenFile)}`,
        `TEABLE_BASE_URL=${JSON.stringify(`${server.url.origin}/api`)}`,
        helpers,
        'tb /base/access/all >/dev/null',
        'tb_write POST /table/tblSample/record -H "Content-Type: application/json" --data-binary \'{"fieldKeyType":"name","records":[{"fields":{"Name":"Acme"}}]}\' >/dev/null',
        'tb_write PATCH /table/tblSample/record/recSample -H "Content-Type: application/json" --data-binary \'{"fieldKeyType":"name","record":{"fields":{"Status":"Archived"}}}\' >/dev/null',
        'tb_write PATCH /table/tblSample/record -H "Content-Type: application/json" --data-binary \'{"fieldKeyType":"name","records":[{"id":"recSample","fields":{"Status":"Archived"}}]}\' >/dev/null',
        'tb_write DELETE /table/tblSample/record/recSample >/dev/null',
        'tb_write DELETE /table/tblSample/record -G --data-urlencode "recordIds[]=recSample" >/dev/null',
      ].join('\n')

      const result = await runBash(script)

      expect(result.exitCode, result.stderr).toBe(0)
      expect(requests).toHaveLength(6)

      expect(requests[0]).toMatchObject({
        method: 'GET',
        path: '/api/base/access/all',
        authorization: 'Bearer teable-edit-token',
      })
      expect(requests[1]).toMatchObject({
        method: 'POST',
        path: '/api/table/tblSample/record',
        authorization: 'Bearer teable-edit-token',
        contentType: 'application/json',
      })
      expect(JSON.parse(requests[1]!.body)).toEqual({
        fieldKeyType: 'name',
        records: [{ fields: { Name: 'Acme' } }],
      })
      expect(requests[2]).toMatchObject({
        method: 'PATCH',
        path: '/api/table/tblSample/record/recSample',
        authorization: 'Bearer teable-edit-token',
        contentType: 'application/json',
      })
      expect(JSON.parse(requests[2]!.body)).toEqual({
        fieldKeyType: 'name',
        record: { fields: { Status: 'Archived' } },
      })
      expect(requests[3]).toMatchObject({
        method: 'PATCH',
        path: '/api/table/tblSample/record',
        authorization: 'Bearer teable-edit-token',
        contentType: 'application/json',
      })
      expect(JSON.parse(requests[3]!.body)).toEqual({
        fieldKeyType: 'name',
        records: [{ id: 'recSample', fields: { Status: 'Archived' } }],
      })
      expect(requests[4]).toMatchObject({
        method: 'DELETE',
        path: '/api/table/tblSample/record/recSample',
        authorization: 'Bearer teable-edit-token',
      })
      expect(requests[5]).toMatchObject({
        method: 'DELETE',
        path: '/api/table/tblSample/record',
        query: '?recordIds[]=recSample',
        authorization: 'Bearer teable-edit-token',
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('read-only Vault token receives upstream 403 error on writes', async () => {
    const content = readFileSync(skillPath, 'utf8')
    const helpers = extractHelperCode(content)
    const dir = mkdtempSync(join(tmpdir(), 'nuphos-teable-ro-'))
    const tokenFile = join(dir, 'token')

    writeFileSync(tokenFile, 'teable-readonly-token')
    chmodSync(tokenFile, 0o600)

    try {
      const script = [
        'set -euo pipefail',
        `TOKEN_FILE=${JSON.stringify(tokenFile)}`,
        `TEABLE_BASE_URL=${JSON.stringify(`${server.url.origin}/api`)}`,
        helpers,
        'tb_write POST /table/tblSample/record -H "Content-Type: application/json" --data-binary \'{"records":[]}\'',
      ].join('\n')

      const result = await runBash(script)

      expect(result.exitCode).not.toBe(0)
      expect(result.stdout).toContain('Forbidden: read-only token')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
