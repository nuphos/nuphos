import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as transfers from '@/lib/file-transfer/service'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'

import { controlRegistry } from './agent-chat-registry'
import { parseRuntimeFile, readRuntimeFile, shareRuntimeFile } from './runtime-file'

let conversations: Record<string, Record<string, unknown> | null>
let openabLookup: Record<string, { sessionId: string }>
let calls = 0
const endpoint = { runtimeId: 'r', url: 'wss://agent.test/acp', authKey: 'fixture' }

useAgentDb({
  getReadableConversation: async (sessionId: string) => conversations[sessionId] ?? null,
  agentConversations: () =>
    ({
      findOne: async (filter: Record<string, unknown>) => {
        const key = filter['claudeCodePreview.openabSessionId']

        return typeof key === 'string' ? (openabLookup[key] ?? null) : null
      },
    }) as unknown as ReturnType<typeof import('@/lib/agent/db').agentConversations>,
})
useRuntimeCatalog({
  requireRuntimeInstance: async () => ({
    id: 'r',
    provider: 'codex',
    status: 'active',
    kind: 'development',
  }),
  developmentRuntimeEndpoint: () => endpoint,
})
let restore = () => {}

afterEach(() => restore())

beforeEach(() => {
  const acquire = spyOn(controlRegistry, 'acquire').mockResolvedValue({
    runJob: async (request: { stdin: string }) => {
      calls++
      expect(JSON.parse(request.stdin).params).toEqual({
        path: 'report.md',
        workspace: '/workspace',
        action: 'read',
        sessionId: 's',
        sessionHomeEpoch: conversations.s?.sessionHomeEpoch ?? 0,
        identifyCrossConversation: true,
      })

      return { stdout: JSON.stringify({ name: 'report.md', data: 'aGk=', size: 2 }) }
    },
  } as unknown as Awaited<ReturnType<typeof controlRegistry.acquire>>)
  const jobs = spyOn(controlRegistry, 'runtimeJobs').mockReturnValue(['panel'])

  restore = () => {
    acquire.mockRestore()
    jobs.mockRestore()
  }
  calls = 0
  openabLookup = {}
  conversations = { s: { sessionId: 's', userId: 'owner', teamId: 'team', runtimeId: 'r' } }
})

test('reads the requested source through its panel job', async () => {
  expect(await readRuntimeFile('team', 'owner', 'r', 's', 'report.md')).toEqual({
    name: 'report.md',
    data: 'aGk=',
    size: 2,
  })
  expect(calls).toBe(1)
})

test('rejects another viewer, team and unrelated runtime before reading', async () => {
  for (const value of [
    null,
    { sessionId: 's', userId: 'someone', teamId: 'team', runtimeId: 'r' },
    { sessionId: 's', userId: 'owner', teamId: 'other', runtimeId: 'r' },
    { sessionId: 's', userId: 'owner', teamId: 'team', runtimeId: 'other' },
  ]) {
    conversations = { s: value }
    await expect(readRuntimeFile('team', 'owner', 'r', 's', 'report.md')).rejects.toThrow()
  }
  expect(calls).toBe(0)
})

test('end-to-end with real file program: reads own and cross-conversation Antigravity artifacts and refuses another user', async () => {
  restore()
  const userDir = await mkdtemp(join(tmpdir(), 'runtime-file-e2e-'))
  const workspace = join(userDir, 'workspace')
  const agyCli = join(userDir, 'antigravity-home', '.gemini', 'antigravity-cli')
  const ownBrain = join(agyCli, 'brain', 'agy-own')
  const otherOwnBrain = join(agyCli, 'brain', 'agy-subtask')
  const someoneBrain = join(agyCli, 'brain', 'agy-someone')
  const openabDir = join(userDir, 'openab-home-antigravity', '.openab')

  try {
    await mkdir(workspace, { recursive: true })
    await mkdir(join(ownBrain, '.system_generated'), { recursive: true })
    await mkdir(otherOwnBrain, { recursive: true })
    await mkdir(someoneBrain, { recursive: true })
    await mkdir(openabDir, { recursive: true })
    await writeFile(join(ownBrain, 'own.md'), 'own report')
    await writeFile(join(ownBrain, '.system_generated', 'log.txt'), 'hidden')
    await writeFile(join(otherOwnBrain, 'subtask.md'), 'subtask report')
    await writeFile(join(someoneBrain, 'private.md'), 'someone else')
    await writeFile(join(agyCli, 'antigravity-oauth-token'), 'oauth-secret')
    await writeFile(
      join(openabDir, 'thread_map.json'),
      JSON.stringify({
        'acp:acp_own': 'agy-own',
        'acp:acp_sub': 'agy-subtask',
        'acp:acp_someone': 'agy-someone',
      }),
    )

    const acquire = spyOn(controlRegistry, 'acquire').mockResolvedValue({
      runJob: async (request: { stdin: string }) => {
        const { runner, params } = JSON.parse(request.stdin) as {
          runner: string
          params: Record<string, unknown>
        }
        // eslint-disable-next-line sonarjs/no-os-command-from-path -- Runs the real file program against synthetic temporary files, without a shell.
        const stdout = execFileSync('node', ['--input-type=module', '-e', runner], {
          input: JSON.stringify({ ...params, workspace }),
          env: { PATH: process.env.PATH, HOME: userDir },
          encoding: 'utf8',
          timeout: 5000,
        })

        return { stdout }
      },
    } as unknown as Awaited<ReturnType<typeof controlRegistry.acquire>>)
    const jobs = spyOn(controlRegistry, 'runtimeJobs').mockReturnValue(['panel'])

    restore = () => {
      acquire.mockRestore()
      jobs.mockRestore()
    }
    conversations = {
      s: {
        sessionId: 's',
        userId: 'owner',
        teamId: 'team',
        runtimeId: 'r',
        claudeCodePreview: { openabSessionId: 'sess_own', runtimeUrl: endpoint.url },
      },
      'sub-s': {
        sessionId: 'sub-s',
        userId: 'owner',
        teamId: 'team',
        runtimeId: 'r',
        claudeCodePreview: { openabSessionId: 'sess_sub', runtimeUrl: endpoint.url },
      },
      'other-user-s': {
        sessionId: 'other-user-s',
        userId: 'someone',
        teamId: 'team',
        runtimeId: 'r',
        claudeCodePreview: { openabSessionId: 'sess_someone', runtimeUrl: endpoint.url },
      },
    }
    openabLookup = {
      sess_sub: { sessionId: 'sub-s' },
      sess_someone: { sessionId: 'other-user-s' },
    }

    const own = await readRuntimeFile('team', 'owner', 'r', 's', join(ownBrain, 'own.md'))

    expect(Buffer.from(own.data, 'base64').toString()).toBe('own report')

    const cross = await readRuntimeFile(
      'team',
      'owner',
      'r',
      's',
      join(otherOwnBrain, 'subtask.md'),
    )

    expect(Buffer.from(cross.data, 'base64').toString()).toBe('subtask report')

    await expect(
      readRuntimeFile('team', 'owner', 'r', 's', join(someoneBrain, 'private.md')),
    ).rejects.toThrow('Not allowed to preview this file.')
    await expect(
      readRuntimeFile('team', 'owner', 'r', 's', join(ownBrain, '.system_generated', 'log.txt')),
    ).rejects.toThrow('Not allowed to preview this file.')
    await expect(
      readRuntimeFile('team', 'owner', 'r', 's', join(agyCli, 'antigravity-oauth-token')),
    ).rejects.toThrow('Not allowed to preview this file.')
  } finally {
    await rm(userDir, { recursive: true, force: true })
  }
})

test('a moved conversation reads the original runtime without redirecting', async () => {
  conversations = {
    s: {
      sessionId: 's',
      userId: 'owner',
      teamId: 'team',
      runtimeId: 'new',
      previousRuntimeUrls: [endpoint.url],
    },
  }
  expect((await readRuntimeFile('team', 'owner', 'r', 's', 'report.md')).name).toBe('report.md')
})

test('maps file errors and rejects malformed runtime responses', () => {
  expect(() => parseRuntimeFile('{"error":"file_not_found"}')).toThrow('moved or deleted')
  expect(() => parseRuntimeFile('{"error":"file_too_large"}')).toThrow('750 KiB')
  for (const value of [
    'garbage',
    'null',
    '{}',
    '{"name":"x","size":99,"data":"aGk="}',
    '{"error":"cross_conversation_owner","ownerSessionId":"secret"}',
  ])
    expect(() => parseRuntimeFile(value)).toThrow()
})

test('a large file is sized, uploaded to a new download transfer, then finalized', async () => {
  restore()
  const params: Record<string, unknown>[] = []
  const acquire = spyOn(controlRegistry, 'acquire').mockResolvedValue({
    runJob: async (request: { stdin: string; timeoutMs: number }) => {
      params.push({ ...JSON.parse(request.stdin).params, timeoutMs: request.timeoutMs })

      return { stdout: JSON.stringify({ name: 'clip.mp4', size: 46_000_000 }) }
    },
  } as unknown as Awaited<ReturnType<typeof controlRegistry.acquire>>)
  const jobs = spyOn(controlRegistry, 'runtimeJobs').mockReturnValue(['panel'])
  const create = spyOn(transfers, 'createTransfer').mockResolvedValue({
    groupId: 'g',
    direction: 'download',
    status: 'pending',
    expiresAt: '',
    files: [
      {
        id: 'f',
        fileName: 'clip.mp4',
        relPath: 'clip.mp4',
        uploadUrl: 'https://s3/put',
        expiresAt: '',
      },
    ],
  })
  const finalize = spyOn(transfers, 'finalizeTransfer').mockResolvedValue({
    status: 'ready',
  } as Awaited<ReturnType<typeof transfers.finalizeTransfer>>)
  const resolve = spyOn(transfers, 'resolveDownloads').mockResolvedValue({
    files: [{ downloadUrl: 'https://s3/get' }],
  } as Awaited<ReturnType<typeof transfers.resolveDownloads>>)

  restore = () => {
    for (const spy of [acquire, jobs, create, finalize, resolve]) spy.mockRestore()
  }
  conversations = {
    s: {
      sessionId: 's',
      userId: 'owner',
      teamId: '0123456789abcdef01234567',
      runtimeId: 'r',
    },
  }

  expect(
    await shareRuntimeFile('0123456789abcdef01234567', 'owner', 'r', 's', '/data/clip.mp4'),
  ).toEqual({
    groupId: 'g',
    fileId: 'f',
    fileName: 'clip.mp4',
    size: 46_000_000,
    url: 'https://s3/get',
  })
  expect(
    params.map(({ action, url, size, timeoutMs }) => ({ action, url, size, timeoutMs })),
  ).toEqual([
    { action: 'stat', url: undefined, size: undefined, timeoutMs: 10_000 },
    { action: 'upload', url: 'https://s3/put', size: 46_000_000, timeoutMs: 110_000 },
  ])
  expect(create.mock.calls[0]?.[1]).toBe('download')
  // The user's own transfer: no download card in the conversation.
  expect(create.mock.calls[0]?.[0].sessionId).toBeUndefined()
})
