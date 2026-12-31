import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  countRefKinds,
  formatDuration,
  linkAttachmentRefs,
  referencedRefs,
  refKind,
} from './attachmentRefs.ts'

const counts = countRefKinds(['a.png', 'clip.MOV', 'b.jpg', 'notes.pdf', 'logo.svg'])

test('counts images and videos separately', () => {
  assert.deepEqual(counts, { image: 2, video: 1 })
  assert.equal(refKind('x.webm'), 'video')
})

test('links only tokens that have an attachment', () => {
  assert.equal(
    linkAttachmentRefs('[Image #2] [Video #1] [Image #3]', counts),
    '[Image 2](#attachment:image:2) [Video 1](#attachment:video:1) [Image #3]',
  )
})

test('leaves code as written', () => {
  const text = 'run `[Image #1]`\n```\n[Image #1]\n```'

  assert.equal(linkAttachmentRefs(text, counts), text)
  assert.equal(referencedRefs(text, counts).size, 0)
})

test('collects referenced attachments', () => {
  assert.deepEqual([...referencedRefs('see [Image #1] [Video #1]', counts)], ['image:1', 'video:1'])
})

test('formats a duration', () => {
  assert.equal(formatDuration(14.2), '0:14')
  assert.equal(formatDuration(725), '12:05')
  assert.equal(formatDuration(Number.NaN), '')
})
