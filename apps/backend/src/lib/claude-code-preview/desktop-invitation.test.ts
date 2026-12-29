import { afterEach, beforeEach, expect, test } from 'bun:test'

import { recheckInvitation } from './desktop-invitation'

import type { Invited } from './desktop-invitation'

// Run with: cd apps/backend && bun test src/lib/claude-code-preview/desktop-invitation.test.ts

const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

let rejections: unknown[] = []
const record = (reason: unknown) => {
  rejections.push(reason)
}

beforeEach(() => {
  rejections = []
  process.on('unhandledRejection', record)
})
afterEach(() => {
  process.off('unhandledRejection', record)
})

/** The first `count` answers, however late a loaded machine delivers them. */
function firstAnswers(
  count: number,
  invitedNow: () => Promise<Invited | undefined>,
  { wait, apply }: { wait?: number; apply?: () => void } = {},
) {
  return new Promise<(Invited | undefined)[]>((resolve) => {
    const answers: (Invited | undefined)[] = []
    const stop = recheckInvitation(
      invitedNow,
      5,
      (now) => {
        answers.push(now)
        if (answers.length === count) {
          stop()
          resolve(answers)
        }
        apply?.()
      },
      wait,
    )
  })
}

test('a check that never answers is no invitation', async () => {
  expect(await firstAnswers(1, () => new Promise(() => {}))).toEqual([undefined])
})

test('an apply that throws leaves no unhandled rejection, and the checks go on', async () => {
  await firstAnswers(2, async () => 'view', {
    apply: () => {
      throw new Error('the socket is already closed')
    },
  })

  await settle()
  expect(rejections).toEqual([])
})

test('a check slower than the interval but within the wait still answers', async () => {
  const slow = () => new Promise<Invited>((resolve) => setTimeout(() => resolve('view'), 15))

  expect(await firstAnswers(1, slow, { wait: 1_000 })).toEqual(['view'])
})
