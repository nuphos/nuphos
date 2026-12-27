import { describe, expect, test } from 'bun:test'

import { parseRuntimeFrame } from './runtime-frame'
import { mintRuntimeSkillsToken } from './runtime-skills-token'
import { redactSignedTokens } from './signed-token-redaction'
import {
  mintPreviewMcpToken,
  personalCredentialSubject,
  scopedPathAllowed,
  verifyPreviewMcpToken,
} from './mcp-token'

describe('preview MCP token', () => {
  test('round-trips its (user, session, team) scope', async () => {
    const token = await mintPreviewMcpToken({
      userId: 'user-1',
      sessionId: 'conv-1',
      teamId: 'team-1',
      apiOrigin: 'https://backend.test/',
    })
    const claims = verifyPreviewMcpToken(token)

    expect(claims).toMatchObject({
      sub: 'user-1',
      own: 'user-1',
      sid: 'conv-1',
      tid: 'team-1',
      ori: 'https://backend.test',
    })
    // Never the general session-token shape — only conversation-aware
    // middleware may accept it.
    expect(token.split('.')).toHaveLength(3)
  })

  test('is not minted without the backend origin its holder calls', async () => {
    await expect(
      // @ts-expect-error the origin is required
      mintPreviewMcpToken({ userId: 'user-1', sessionId: 'conv-1', teamId: 'team-1' }),
    ).rejects.toThrow()
  })

  test('binds a shared-channel actor separately from the conversation owner', async () => {
    const token = await mintPreviewMcpToken({
      userId: 'actor-2',
      conversationOwnerUserId: 'owner-1',
      sessionId: 'conv-1',
      teamId: 'team-1',
      apiOrigin: 'https://backend.test',
    })

    expect(verifyPreviewMcpToken(token)).toMatchObject({
      sub: 'actor-2',
      own: 'owner-1',
      sid: 'conv-1',
      tid: 'team-1',
    })
  })

  test('rejects tampered payloads and garbage', async () => {
    const token = await mintPreviewMcpToken({
      userId: 'user-1',
      sessionId: 'conv-1',
      teamId: 'team-1',
      apiOrigin: 'https://backend.test',
    })
    const [head = '', payload = '', signature = ''] = token.split('.')
    const forged = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      tid: string
    }

    forged.tid = 'team-2'
    const forgedToken = `${head}.${Buffer.from(JSON.stringify(forged)).toString('base64url')}.${signature}`

    expect(verifyPreviewMcpToken(forgedToken)).toBeNull()
    expect(verifyPreviewMcpToken('not-a-token')).toBeNull()
    expect(verifyPreviewMcpToken('')).toBeNull()
  })

  test('rejects expired tokens', async () => {
    const token = await mintPreviewMcpToken({
      userId: 'user-1',
      sessionId: 'conv-1',
      teamId: 'team-1',
      apiOrigin: 'https://backend.test',
      ttlSec: -10,
    })

    expect(verifyPreviewMcpToken(token)).toBeNull()
  })

  test('binds the token to its API origin', async () => {
    const token = await mintPreviewMcpToken({
      userId: 'user-1',
      sessionId: 'conv-1',
      teamId: 'team-1',
      apiOrigin: 'https://local-tunnel.example/',
    })

    expect(verifyPreviewMcpToken(token)).toMatchObject({ ori: 'https://local-tunnel.example' })
  })
})

describe('scopedPathAllowed', () => {
  const claims = { sid: 'conv-1', tid: 'team-1' }

  test('accepts everything under the conversation team mount, with or without prefix', async () => {
    expect(scopedPathAllowed('/agent-sessions/conv-1/teams/team-1/mcp', claims)).toBe(true)
    expect(scopedPathAllowed('/agent-sessions/conv-1/teams/team-1/mcp-tools', claims)).toBe(true)
    expect(
      scopedPathAllowed(
        '/agent-sessions/conv-1/teams/team-1/aws-accounts/123/clusters/prod/exec-credential',
        claims,
      ),
    ).toBe(true)
    expect(scopedPathAllowed('/conv-1/teams/team-1/aws-accounts/123/credentials', claims)).toBe(
      true,
    )
  })

  test('rejects other sessions, other teams, and non-team paths', async () => {
    expect(scopedPathAllowed('/agent-sessions/other/teams/team-1/mcp', claims)).toBe(false)
    expect(scopedPathAllowed('/agent-sessions/conv-1/teams/other/mcp', claims)).toBe(false)
    expect(scopedPathAllowed('/agent-sessions/conv-1/kubeconfig', claims)).toBe(false)
    expect(scopedPathAllowed('/teams/team-1/claude-code-runtimes', claims)).toBe(false)
  })
})

describe('personalCredentialSubject', () => {
  const mint = (humanTurn?: boolean) =>
    mintPreviewMcpToken({
      userId: 'actor-2',
      conversationOwnerUserId: 'owner-1',
      sessionId: 'conv-1',
      teamId: 'team-1',
      apiOrigin: 'https://backend.test',
      humanTurn,
    })

  test('is the sender on a member’s own turn and the session owner on the owner’s automated turns', async () => {
    expect(personalCredentialSubject(`Bearer ${await mint(true)}`)).toBe('actor-2')
    const automated = await mintPreviewMcpToken({
      userId: 'owner-1',
      sessionId: 'conv-1',
      teamId: 'team-1',
      apiOrigin: 'https://backend.test',
    })

    expect(personalCredentialSubject(`Bearer ${automated}`)).toBe('owner-1')
  })

  test('is nobody on a turn acting for someone other than the owner without being their own', async () => {
    expect(personalCredentialSubject(`Bearer ${await mint(false)}`)).toBeNull()
    expect(personalCredentialSubject(`Bearer ${await mint()}`)).toBeNull()
  })

  test('is nobody when the agent asks for the team identity', async () => {
    expect(personalCredentialSubject(`Bearer ${await mint(true)}`, 'team')).toBeNull()
    expect(personalCredentialSubject(`Bearer ${await mint()}`, 'team')).toBeNull()
  })

  test('ignores missing, non-bearer and forged tokens', async () => {
    const [head = '', , signature = ''] = (await mint()).split('.')
    const forged = Buffer.from(JSON.stringify({ sub: 'x', own: 'x', hum: true })).toString(
      'base64url',
    )

    expect(personalCredentialSubject(undefined)).toBeNull()
    expect(personalCredentialSubject(await mint(true))).toBeNull()
    expect(personalCredentialSubject(`Bearer ${head}.${forged}.${signature}`)).toBeNull()
  })
})

describe('redactSignedTokens', () => {
  test('replaces tokens this backend signed, including inside raw JSON', async () => {
    const token = await mintPreviewMcpToken({
      userId: 'user-1',
      sessionId: 'conv-1',
      teamId: 'team-1',
      apiOrigin: 'https://backend.test',
    })
    const skills = mintRuntimeSkillsToken('team-1', 'user-1')
    const frame = JSON.stringify({ text: `NUPHOS_TOKEN=${token}\nBearer ${token}\tS=${skills}` })

    expect(JSON.parse(redactSignedTokens(frame))).toEqual({
      text: 'NUPHOS_TOKEN=[redacted]\nBearer [redacted]\tS=[redacted]',
    })
  })

  test.each(['\n', '\r\n', '\t'])('replaces a token right after %j in raw JSON', async (before) => {
    const token = await mintPreviewMcpToken({
      userId: 'user-1',
      sessionId: 'conv-1',
      teamId: 'team-1',
      apiOrigin: 'https://backend.test',
    })
    const skills = mintRuntimeSkillsToken('team-1', 'user-1')
    const frame = JSON.stringify({ text: `a${before}${token}${before}${skills}${before}b` })

    expect(JSON.parse(redactSignedTokens(frame))).toEqual({
      text: `a${before}[redacted]${before}[redacted]${before}b`,
    })
    expect(redactSignedTokens(`?next=%3D${token}%26c`)).toBe('?next=%3D[redacted]%26c')
  })

  test('replaces a run of tokens whatever is mixed into it', async () => {
    const token = await mintPreviewMcpToken({
      userId: 'user-1',
      sessionId: 'conv-1',
      teamId: 'team-1',
      apiOrigin: 'https://backend.test',
    })
    const skills = mintRuntimeSkillsToken('team-1', 'user-1')
    const foreign = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl'
    const runs = [
      [skills + skills + skills, '[redacted]'],
      [skills + token + skills, '[redacted]'],
      [token + skills + token, '[redacted]'],
      [`${foreign}-${skills}`, `${foreign}-[redacted]`],
      [`eyJa.b.${skills}`, 'eyJa.b.[redacted]'],
      [`eyJa.b.${token}`, 'eyJa.b.[redacted]'],
      [`${skills}x${token}`, '[redacted]'],
      [`${skills}eyJa${token}`, '[redacted]'],
      [`${skills}nuphos-${token}_1`, '[redacted]'],
      [`${skills},x${token}, b`, '[redacted], b'],
      [`${skills}/x${skills}，完成`, '[redacted]，完成'],
      [`nuphos-runtime-skills-v1.:x${token}`, '[redacted]'],
      [skills + foreign, '[redacted]'],
      [`${token}.${skills}${token}/x${token}`, '[redacted].[redacted]'],
      [`${skills}.${token}.${skills}/_${token},eyJa${token}`, '[redacted]'],
      [`${token}..${skills}${foreign},x${skills}:x${token}。`, '[redacted]..[redacted]。'],
      [`${token}.`, '[redacted].'],
    ] as const

    for (const [run, expected] of runs) {
      const safe = redactSignedTokens(`a ${run} b`)

      // A signature may end in `-`, where the next token gets a marker of its own.
      expect(safe.replaceAll(/(?:\[redacted\])+/gu, '[redacted]')).toBe(`a ${expected} b`)
      expect(parseRuntimeFrame(JSON.stringify({ title: `a ${run} b` }))).toEqual({ title: safe })
    }
  })

  test.each([
    `eyJabc.${'eyJ-'.repeat(50_000)}.${'A'.repeat(43)}`,
    'nuphos-runtime-skills-v1./'.repeat(10_000),
  ])('stays quick on long text that only looks like tokens', (long) => {
    const started = performance.now()

    expect(redactSignedTokens(long)).toBe(long)
    expect(performance.now() - started).toBeLessThan(1000)
  })

  test('keeps JWTs it did not sign and plain text', async () => {
    const foreign = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl'

    expect(redactSignedTokens(`id_token=${foreign} ok`)).toBe(`id_token=${foreign} ok`)
  })
})
