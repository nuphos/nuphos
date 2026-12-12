import assert from 'node:assert/strict'

import { afterEach, mock, test } from 'bun:test'

const read = mock(async (_args: { maxBytes: number }): Promise<Uint8Array | null> =>
  Uint8Array.of(1),
)
const success = mock(() => {})
const failure = mock(() => {})

mock.module('../../../api', () => ({ api: { fileTransferReadOne: read } }))
mock.module('../../../i18n', () => ({ t: (text: string) => text }))
mock.module('../../ui/toast', () => ({
  toast: { success, error: failure, apiError: failure },
}))

const { copyTransferImage } = await import('./copyTransferImage')
const source = { teamId: 'team', groupId: 'group', fileId: 'image', fileName: 'image.webp' }
const original = new Map<string, PropertyDescriptor | undefined>()

function stub(key: string, value: unknown) {
  original.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  Object.defineProperty(globalThis, key, { value, configurable: true })
}

afterEach(() => {
  for (const [key, descriptor] of original) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
  }
  original.clear()
  read.mockReset()
  read.mockImplementation(async () => Uint8Array.of(1))
  success.mockClear()
  failure.mockClear()
})

function clipboardFixture(width = 640, height = 480) {
  const writes: Blob[] = []
  const draw = mock(() => {})
  const encode = mock(async ({ type }: { type: string }) => new Blob(['pixels'], { type }))
  const canvas = mock((w: number, h: number) => {
    assert.deepEqual([w, h], [width, height])

    return { getContext: () => ({ drawImage: draw }), convertToBlob: encode }
  })

  stub(
    'Image',
    class {
      naturalWidth = width
      naturalHeight = height
      decode = async () => {}
    },
  )
  stub('OffscreenCanvas', canvas)
  stub(
    'ClipboardItem',
    class {
      constructor(readonly types: Record<string, Promise<Blob>>) {}
    },
  )
  stub('navigator', {
    clipboard: {
      async write([item]: { types: Record<string, Promise<Blob>> }[]) {
        writes.push(await item.types['image/png'])
      },
    },
  })

  return { writes, canvas, draw, encode }
}

test('copies original-size pixels as PNG through the scoped, capped file read', async () => {
  const { writes, draw, encode } = clipboardFixture()

  await copyTransferImage({ ...source, channelId: 'chat' })

  assert.deepEqual(read.mock.calls[0], [
    {
      teamId: 'team',
      groupId: 'group',
      fileId: 'image',
      channelId: 'chat',
      maxBytes: 25 * 1024 ** 2,
    },
  ])
  assert.equal(draw.mock.calls.length, 1)
  assert.deepEqual(encode.mock.calls[0], [{ type: 'image/png' }])
  assert.equal(writes[0]?.type, 'image/png')
  assert.equal(await writes[0]?.text(), 'pixels')
  assert.equal(success.mock.calls.length, 1)
})

test('leaves the clipboard intact when the bounded byte reader refuses the image', async () => {
  const { writes, canvas } = clipboardFixture()

  read.mockResolvedValueOnce(null)

  await copyTransferImage(source)

  assert.equal(writes.length, 0)
  assert.equal(canvas.mock.calls.length, 0)
  assert.equal(failure.mock.calls.length, 1)
})

test('rejects a decoded image above the pixel limit before creating a canvas', async () => {
  const { writes, canvas } = clipboardFixture(8001, 5000)

  await copyTransferImage(source)

  assert.equal(writes.length, 0)
  assert.equal(canvas.mock.calls.length, 0)
  assert.equal(failure.mock.calls.length, 1)
})

test('a slower copy never reaches the clipboard after a newer copy', async () => {
  const { writes } = clipboardFixture()
  const slow = Promise.withResolvers<Uint8Array>()

  read.mockReturnValueOnce(slow.promise)

  const older = copyTransferImage(source)

  await copyTransferImage({ ...source, fileId: 'second' })
  slow.resolve(Uint8Array.of(1))
  await older

  assert.equal(writes.length, 1)
  assert.equal(success.mock.calls.length, 1)
  assert.equal(failure.mock.calls.length, 0)
})

test('reports a missing clipboard before reading the attachment', async () => {
  stub('navigator', {})

  await copyTransferImage(source)

  assert.equal(read.mock.calls.length, 0)
  assert.equal(failure.mock.calls.length, 1)
})
