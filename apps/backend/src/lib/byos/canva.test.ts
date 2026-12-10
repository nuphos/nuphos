import { describe, expect, test } from 'bun:test'

import { canvaUser } from '@/routes/canva-app'

import { executeCanvaTool } from './canva'

describe('Canva tool names', () => {
  test.each(['canva_who_am_i', 'VERCEL_LIST_PROJECTS', 'CANVA_', '../CANVA_X', 'CANVA_X/../y'])(
    'refuses %s before any request',
    async (tool) => {
      await expect(executeCanvaTool('ca_x', 'u', tool, {})).rejects.toMatchObject({ status: 400 })
    },
  )
})

describe('canvaUser', () => {
  test('reads the profile from CANVA_WHO_AM_I', () => {
    expect(canvaUser({ data: { user_id: 'u1', display_name: 'Ada' } })).toEqual({
      handle: 'Ada',
      email: null,
    })
  })
  test('accepts a profile without the data envelope', () => {
    expect(canvaUser({ user_id: 'u1', display_name: 'Ada' })).toEqual({
      handle: 'Ada',
      email: null,
    })
  })
  test('falls back to the user id when there is no display name', () => {
    expect(canvaUser({ data: { user_id: 'u1' } })).toEqual({ handle: 'u1', email: null })
  })
  test('rejects a profile without a user id', () => {
    expect(() => canvaUser({ data: { display_name: 'x' } })).toThrow()
    expect(() => canvaUser(null)).toThrow()
  })
})
