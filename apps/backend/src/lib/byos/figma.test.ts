import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'

import { config } from '@/config'
import * as composioClient from '@/lib/composio'
import { figmaUser } from '@/routes/figma-app'

import {
  FIGMA_TOOLS,
  FIGMA_WRITE_TOOLS,
  executeFigmaTool,
  figmaTokenRevoked,
  figmaToolArguments,
} from './figma'

const KEY = 'AbCdEf0123456789'
const byName = (a: string, b: string) => a.localeCompare(b)

describe('Figma tool allow-list', () => {
  test('offers reads and the comment thread, nothing else', () => {
    expect([...FIGMA_TOOLS].toSorted(byName)).toEqual([
      'FIGMA_ADD_A_COMMENT_TO_A_FILE',
      'FIGMA_ADD_A_REACTION_TO_A_COMMENT',
      'FIGMA_DELETE_A_COMMENT',
      'FIGMA_DELETE_A_REACTION',
      'FIGMA_GET_COMMENTS_IN_A_FILE',
      'FIGMA_GET_CURRENT_USER',
      'FIGMA_GET_FILE_JSON',
      'FIGMA_GET_FILE_METADATA',
      'FIGMA_GET_FILE_NODES',
      'FIGMA_RENDER_IMAGES_OF_FILE_NODES',
    ])
  })
  test('counts only the comment tools as writes', () => {
    expect([...FIGMA_WRITE_TOOLS].toSorted(byName)).toEqual([
      'FIGMA_ADD_A_COMMENT_TO_A_FILE',
      'FIGMA_ADD_A_REACTION_TO_A_COMMENT',
      'FIGMA_DELETE_A_COMMENT',
      'FIGMA_DELETE_A_REACTION',
    ])
    for (const tool of FIGMA_WRITE_TOOLS) expect(FIGMA_TOOLS.has(tool)).toBe(true)
  })
  test('accepts a comment, a reply and a pinned comment', () => {
    expect(
      figmaToolArguments('FIGMA_ADD_A_COMMENT_TO_A_FILE', { file_key: KEY, message: 'hi' }),
    ).toEqual({ file_key: KEY, message: 'hi' })
    expect(
      figmaToolArguments('FIGMA_ADD_A_COMMENT_TO_A_FILE', {
        file_key: KEY,
        message: 'hi',
        comment_id: '1234567890',
      }),
    ).toEqual({ file_key: KEY, message: 'hi', comment_id: '1234567890' })
    expect(
      figmaToolArguments('FIGMA_ADD_A_COMMENT_TO_A_FILE', {
        file_key: KEY,
        message: 'hi',
        client_meta: { node_id: '12:345', node_offset: { x: 4, y: 8 } },
      }),
    ).toEqual({
      file_key: KEY,
      message: 'hi',
      client_meta: { node_id: '12:345', node_offset: { x: 4, y: 8 } },
    })
  })
  test('takes a shortcode to add a reaction and the character to remove one', () => {
    expect(
      figmaToolArguments('FIGMA_ADD_A_REACTION_TO_A_COMMENT', {
        file_key: KEY,
        comment_id: '1',
        emoji: ':+1::skin-tone-2:',
      }),
    ).toEqual({ file_key: KEY, comment_id: '1', emoji: ':+1::skin-tone-2:' })
    expect(
      figmaToolArguments('FIGMA_DELETE_A_REACTION', {
        file_key: KEY,
        comment_id: '1',
        emoji: '👍',
      }),
    ).toEqual({ file_key: KEY, comment_id: '1', emoji: '👍' })
  })
  test('applies the documented defaults', () => {
    expect(figmaToolArguments('FIGMA_GET_FILE_JSON', { file_key: KEY })).toEqual({
      file_key: KEY,
      depth: 2,
    })
    expect(figmaToolArguments('FIGMA_GET_COMMENTS_IN_A_FILE', { file_key: KEY })).toEqual({
      file_key: KEY,
      as_md: true,
    })
  })
  test.each([
    ['FIGMA_GET_FILE_NODES', { file_key: KEY }],
    ['FIGMA_GET_FILE_NODES', { file_key: KEY, ids: '12-345 OR 1' }],
    ['FIGMA_GET_FILE_JSON', { file_key: KEY, geometry: 'paths' }],
    ['FIGMA_RENDER_IMAGES_OF_FILE_NODES', { file_key: KEY, ids: '1:2', scale: 5 }],
    ['FIGMA_GET_CURRENT_USER', { user: 'someone-else' }],
    ['FIGMA_ADD_A_COMMENT_TO_A_FILE', { file_key: KEY }],
    ['FIGMA_ADD_A_COMMENT_TO_A_FILE', { file_key: KEY, message: '' }],
    ['FIGMA_ADD_A_COMMENT_TO_A_FILE', { file_key: KEY, message: 'hi', client_meta: { x: 1 } }],
    [
      'FIGMA_ADD_A_COMMENT_TO_A_FILE',
      { file_key: KEY, message: 'hi', client_meta: { region_height: 10 } },
    ],
    ['FIGMA_DELETE_A_COMMENT', { file_key: KEY }],
    ['FIGMA_DELETE_A_COMMENT', { file_key: KEY, comment_id: '1 OR 1' }],
    // The literal character the delete tool takes; adding one needs a shortcode.
    ['FIGMA_ADD_A_REACTION_TO_A_COMMENT', { file_key: KEY, comment_id: '1', emoji: '👍' }],
    ['FIGMA_DELETE_A_REACTION', { file_key: KEY, comment_id: '1' }],
    // The write tools reach one file at a time, like the reads.
    ['FIGMA_ADD_A_COMMENT_TO_A_FILE', { file_key: 'https://figma.com/design/AbCdEf0123456789/x' }],
    // Still refused: only the comment thread is writable.
    ['FIGMA_CREATE_MODIFY_DELETE_VARIABLES', { file_key: KEY }],
    ['FIGMA_CREATE_A_WEBHOOK', { event_type: 'FILE_UPDATE', endpoint: 'https://example.com' }],
  ])('refuses %s with %j', (tool, args) => {
    expect(() => figmaToolArguments(tool, args)).toThrow()
  })
})

describe('figmaTokenRevoked', () => {
  test('recognizes a revoked token', () => {
    expect(figmaTokenRevoked('{"status":401,"err":"Invalid token"}')).toBe(true)
  })
  test.each([['{"status":403,"err":"Forbidden"}'], ['{"status":404}'], ['not json'], [undefined]])(
    'treats %j as an ordinary failed read',
    (error) => {
      expect(figmaTokenRevoked(error)).toBe(false)
    },
  )
})

describe('a failed call', () => {
  const account = {
    status: 'ACTIVE',
    user_id: 'team:member',
    toolkit: { slug: 'figma' },
    auth_config: { id: 'ac_figma' },
  }
  const realFetch = globalThis.fetch
  const saved = { ...config.byos.composio }
  const authConfigSpy = spyOn(composioClient, 'composioAuthConfigId').mockResolvedValue('ac_figma')

  afterAll(() => authConfigSpy.mockRestore())
  beforeEach(() => {
    Object.assign(config.byos.composio, { apiKey: 'fixture-key' })
    globalThis.fetch = ((url: string | URL | Request) => {
      const target = url instanceof Request ? url.url : url.toString()

      return Promise.resolve(
        new Response(
          JSON.stringify(
            target.includes('/tools/execute/')
              ? {
                  successful: false,
                  data: {},
                  error: 'fixture-secret-token',
                  log_id: 'log_fixture',
                }
              : account,
          ),
        ),
      )
    }) as typeof fetch
  })
  afterEach(() => {
    globalThis.fetch = realFetch
    Object.assign(config.byos.composio, saved)
  })

  async function failure(tool: string, args: Record<string, unknown>) {
    const thrown: unknown = await executeFigmaTool('ca_fixture', 'team:member', tool, args).catch(
      (error: unknown) => error,
    )

    return String(thrown)
  }

  const writeArguments: Record<string, Record<string, unknown>> = {
    FIGMA_ADD_A_COMMENT_TO_A_FILE: { file_key: KEY, message: 'hi' },
    FIGMA_DELETE_A_COMMENT: { file_key: KEY, comment_id: '1' },
    FIGMA_ADD_A_REACTION_TO_A_COMMENT: { file_key: KEY, comment_id: '1', emoji: ':+1:' },
    FIGMA_DELETE_A_REACTION: { file_key: KEY, comment_id: '1', emoji: '👍' },
  }

  test('warns not to retry a write, which may have landed anyway', async () => {
    // Every write tool, so a new one cannot be added without this warning.
    expect(Object.keys(writeArguments).toSorted(byName)).toEqual(
      [...FIGMA_WRITE_TOOLS].toSorted(byName),
    )
    for (const [tool, args] of Object.entries(writeArguments)) {
      const error = await failure(tool, args)

      expect(error).toContain('Do not automatically retry a write.')
      expect(error).toContain('Composio log log_fixture')
      expect(error).not.toContain('fixture-secret-token')
    }
  })
  test('leaves a failed read without that warning', async () => {
    const error = await failure('FIGMA_GET_FILE_METADATA', { file_key: KEY })

    expect(error).toContain('Composio log log_fixture')
    expect(error).not.toContain('retry')
  })
})

describe('figmaUser', () => {
  test('falls back to the id when the handle is missing', () => {
    expect(figmaUser({ id: '123' })).toEqual({ id: '123', handle: '123', email: null })
  })
  test('rejects a profile without an id', () => {
    expect(() => figmaUser({ handle: 'x' })).toThrow()
    expect(() => figmaUser(null)).toThrow()
  })
})
