import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import * as transfers from '@/lib/file-transfer/service'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'

import { controlRegistry } from './agent-chat-registry'
import { readRuntimeFile, parseRuntimeFile, shareRuntimeFile, listRuntimeFiles } from './runtime-file'

let conversations: Record<string, Record<string, unknown> | null>
let openabLookup: { sessionId: string } | null
let calls = 0
const endpoint = { runtimeId: 'r', url: 'wss://agent.test/acp', authKey: 'fixture' }

useAgentDb({
  getReadableConversation: async (sessionId: string) =>
    conversations[sessionId] ?? conversations['*'] ?? null,
  agentConversations: () => ({
    findOne: async () => openabLookup,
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
  openabLookup = null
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

test('rejects another viewer on workspace paths, wrong team, and unrelated runtime before reading', async () => {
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

test('a non-owner viewer without computer access cannot list workspace but can preview conversation outputs with allowWorkspace false', async () => {
  restore()
  const seen: Record<string, unknown>[] = []
  const acquire = spyOn(controlRegistry, 'acquire').mockResolvedValue({
    runJob: async (request: { stdin: string }) => {
      seen.push(JSON.parse(request.stdin).params)

      return { stdout: JSON.stringify({ name: 'report.md', data: 'aGk=', size: 2 }) }
    },
  } as unknown as Awaited<ReturnType<typeof controlRegistry.acquire>>)
  const jobs = spyOn(controlRegistry, 'runtimeJobs').mockReturnValue(['panel'])

  restore = () => {
    acquire.mockRestore()
    jobs.mockRestore()
  }
  conversations = { s: { sessionId: 's', userId: 'someone', teamId: 'team', runtimeId: 'r' } }

  await expect(listRuntimeFiles('team', 'viewer', 'r', 's', '/workspace')).rejects.toThrow(
    'Not allowed to preview this file.',
  )
  const file = await readRuntimeFile(
    'team',
    'viewer',
    'r',
    's',
    '/home/node/.gemini/antigravity-cli/brain/conv-1/report.md',
  )

  expect(file.name).toBe('report.md')
  expect(seen[0]?.allowWorkspace).toBe(false)
})

test('cross-conversation preview authorizes readable source conversation and blocks private ones', async () => {
  restore()
  const seen: Record<string, unknown>[] = []
  const acquire = spyOn(controlRegistry, 'acquire').mockResolvedValue({
    runJob: async (request: { stdin: string }) => {
      const params = JSON.parse(request.stdin).params as Record<string, unknown>

      seen.push(params)
      if (params.identifyCrossConversation)
        return {
          stdout: JSON.stringify({ error: 'cross_conversation_owner', ownerSessionId: 'source-s' }),
        }

      return { stdout: JSON.stringify({ name: 'summary.md', data: 'b2s=', size: 2 }) }
    },
  } as unknown as Awaited<ReturnType<typeof controlRegistry.acquire>>)
  const jobs = spyOn(controlRegistry, 'runtimeJobs').mockReturnValue(['panel'])

  restore = () => {
    acquire.mockRestore()
    jobs.mockRestore()
  }
  conversations = {
    s: { sessionId: 's', userId: 'owner', teamId: 'team', runtimeId: 'r' },
    'source-s': {
      sessionId: 'source-s',
      userId: 'teammate',
      teamId: 'team',
      runtimeId: 'r',
      sessionHomeEpoch: 1,
    },
  }

  const file = await readRuntimeFile(
    'team',
    'owner',
    'r',
    's',
    '/home/node/.gemini/antigravity-cli/brain/agy-2/summary.md',
  )

  expect(file).toEqual({ name: 'summary.md', data: 'b2s=', size: 2 })
  expect(seen).toHaveLength(2)
  expect(seen[1]).toMatchObject({
    sessionId: 'source-s',
    sessionHomeEpoch: 1,
    allowWorkspace: false,
  })
  expect(seen[1]?.identifyCrossConversation).toBeUndefined()

  // Private source conversation (getReadableConversation returns null) fails with forbidden_path.
  conversations = { s: { sessionId: 's', userId: 'owner', teamId: 'team', runtimeId: 'r' } }
  await expect(
    readRuntimeFile(
      'team',
      'owner',
      'r',
      's',
      '/home/node/.gemini/antigravity-cli/brain/agy-private/secret.md',
    ),
  ).rejects.toThrow('Not allowed to preview this file.')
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
  expect(() =>
    parseRuntimeFile('{"error":"cross_conversation_owner","ownerSessionId":"secret"}'),
  ).toThrow('Not allowed to preview this file.')
  for (const value of ['garbage', 'null', '{}', '{"name":"x","size":99,"data":"aGk="}'])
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
