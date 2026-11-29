import { describe, expect, test } from 'bun:test'

import { figmaUser } from '@/routes/figma-app'

import { FIGMA_TOOLS, figmaToolArguments } from './figma'

const KEY = 'AbCdEf0123456789'

describe('Figma tool allow-list', () => {
  test('offers only read tools', () => {
    expect([...FIGMA_TOOLS].toSorted((a, b) => a.localeCompare(b))).toEqual([
      'FIGMA_GET_COMMENTS_IN_A_FILE',
      'FIGMA_GET_CURRENT_USER',
      'FIGMA_GET_FILE_JSON',
      'FIGMA_GET_FILE_METADATA',
      'FIGMA_GET_FILE_NODES',
      'FIGMA_RENDER_IMAGES_OF_FILE_NODES',
    ])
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
    ['FIGMA_ADD_A_COMMENT_TO_A_FILE', { file_key: KEY, message: 'hi' }],
  ])('refuses %s with %j', (tool, args) => {
    expect(() => figmaToolArguments(tool, args)).toThrow()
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
