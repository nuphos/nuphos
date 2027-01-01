import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import * as transfers from '@/lib/file-transfer/service'
import { capabilities } from '@/lib/identity/encryption'
import * as teamEncryption from '@/lib/team-encryption'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'

import { controlRegistry } from './agent-chat-registry'
import { readRuntimeFile, parseRuntimeFile, shareRuntimeFile } from './runtime-file'

let conversation: Record<string, unknown> | null
let calls = 0
const endpoint = { runtimeId: 'r', url: 'wss://agent.test/acp', authKey: 'fixture' }

useAgentDb({ getReadableConversation: async () => conversation })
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
const team = spyOn(teamEncryption, 'teamCapabilities').mockResolvedValue(capabilities())

afterEach(() => restore())
afterAll(() => team.mockRestore())

beforeEach(() => {
  const acquire = spyOn(controlRegistry, 'acquire').mockResolvedValue({
    runJob: async (request: { stdin: string }) => {
      calls++
      expect(JSON.parse(request.stdin).params).toEqual({
        path: 'report.md',
        workspace: '/workspace',
        action: 'read',
        sessionId: 's',
        sessionHomeEpoch: conversation?.sessionHomeEpoch ?? 0,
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
  conversation = { sessionId: 's', userId: 'owner', teamId: 'team', runtimeId: 'r' }
})

test('reads the requested source through its panel job', async () => {
  expect(await readRuntimeFile('team', 'owner', 'r', 's', 'report.md')).toEqual({
    name: 'report.md',
    data: 'aGk=',
    size: 2,
  })
  expect(calls).toBe(1)
})

test('opens no file in an encrypted team', async () => {
  team.mockResolvedValueOnce(capabilities('on'))
  await expect(readRuntimeFile('team', 'owner', 'r', 's', 'report.md')).rejects.toMatchObject({
    status: 409,
    code: 'team_end_to_end_encrypted',
  })
  expect(calls).toBe(0)
})

test('rejects another viewer, team and unrelated runtime before reading', async () => {
  for (const value of [
    null,
    { userId: 'someone', teamId: 'team', runtimeId: 'r' },
    { userId: 'owner', teamId: 'other', runtimeId: 'r' },
    { userId: 'owner', teamId: 'team', runtimeId: 'other' },
  ]) {
    conversation = value
    await expect(readRuntimeFile('team', 'owner', 'r', 's', 'report.md')).rejects.toThrow()
  }
  expect(calls).toBe(0)
})

test('a moved conversation reads the original runtime without redirecting', async () => {
  conversation = {
    userId: 'owner',
    teamId: 'team',
    runtimeId: 'new',
    previousRuntimeUrls: [endpoint.url],
  }
  expect((await readRuntimeFile('team', 'owner', 'r', 's', 'report.md')).name).toBe('report.md')
})

test('maps file errors and rejects malformed runtime responses', () => {
  expect(() => parseRuntimeFile('{"error":"file_not_found"}')).toThrow('no longer exists')
  expect(() => parseRuntimeFile('{"error":"file_too_large"}')).toThrow('750 KiB')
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
  conversation = {
    sessionId: 's',
    userId: 'owner',
    teamId: '0123456789abcdef01234567',
    runtimeId: 'r',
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

test('shareRuntimeFile rejects files over maxBytes right after stat without uploading', async () => {
  const params: { action?: string }[] = []
  const acquire = spyOn(controlRegistry, 'acquire').mockResolvedValue({
    runJob: async (input: { stdin?: string }) => {
      const parsed = JSON.parse(input.stdin ?? '{}') as { params: { action?: string } }

      params.push(parsed.params)

      return { stdout: JSON.stringify({ name: 'big.log', size: 6 * 1024 * 1024 }) }
    },
  } as unknown as Awaited<ReturnType<typeof controlRegistry.acquire>>)
  const create = spyOn(transfers, 'createTransfer')

  restore = () => {
    acquire.mockRestore()
    create.mockRestore()
  }
  conversation = {
    sessionId: 's',
    userId: 'owner',
    teamId: '0123456789abcdef01234567',
    runtimeId: 'r',
  }

  await expect(
    shareRuntimeFile(
      '0123456789abcdef01234567',
      'owner',
      'r',
      's',
      '/data/big.log',
      5 * 1024 * 1024,
    ),
  ).rejects.toMatchObject({ code: 'file_too_large', status: 413 })
  expect(params.map((p) => p.action)).toEqual(['stat'])
  expect(create).not.toHaveBeenCalled()
})
