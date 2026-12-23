import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

const slots: unknown[] = []
let cursor = 0
let dependencies: unknown[] | undefined
let cleanup: (() => void) | undefined
let effect: (() => (() => void) | undefined) | undefined
let calls: string[] = []
let listed: string[] = []
let errorToasts = 0

type Conversation = {
  runtimeId: string
  runtimeLabel: string
  faces?: { id: string; name: string; agent?: object }[]
}
let resolveConversation: (id: string) => Promise<Conversation> = async (_id) => ({
  runtimeId: 'runtime',
  runtimeLabel: 'Local',
})
let list = async (_runtimeId?: string) => ({ entries: [], truncated: false })
let read = async () => ({ name: 'report.txt', data: 'aGk=', size: 2 })
let transfer = async () => ({
  groupId: 'g',
  fileId: 'f',
  fileName: 'clip.mp4',
  size: 46_000_000,
  url: 'https://store/clip',
})
let transferMaxBytes: (number | undefined)[] = []
let readOne = async (): Promise<Uint8Array | null> => new TextEncoder().encode('%PDF')
let linkedTransfer = async () => ({
  ...(await transfer()),
  origin: 'this-computer' as 'this-computer' | 'agent',
})
const tooLarge = () =>
  new Error(`__ATLAS_API_ERROR__${JSON.stringify({ message: 'big', code: 'file_too_large' })}`)

mock.module('../api.ts', {
  namedExports: {
    api: {
      agentGetConversation: (id: string) => {
        calls.push('source')

        return resolveConversation(id)
      },
      atlasListRuntimeFiles: (
        _teamId: string,
        runtimeId: string,
        _sessionId: string,
        path: string,
      ) => {
        calls.push('list')
        listed.push(path)

        return list(runtimeId)
      },
      atlasReadRuntimeFile: () => {
        calls.push('read')

        return read()
      },
      atlasReadLinkedFile: () => {
        calls.push('linked-read')

        return read().then((file) => ({ ...file, origin: 'this-computer' }))
      },
      atlasTransferLinkedFile: (
        _teamId: string,
        _runtimeId: string,
        _sessionId: string,
        _path: string,
        maxBytes?: number,
      ) => {
        calls.push('linked-transfer')
        transferMaxBytes.push(maxBytes)

        return linkedTransfer()
      },
      atlasTransferRuntimeFile: (
        _teamId: string,
        _runtimeId: string,
        _sessionId: string,
        _path: string,
        maxBytes?: number,
      ) => {
        calls.push('transfer')
        transferMaxBytes.push(maxBytes)

        return transfer()
      },
      fileTransferReadOne: async () => {
        calls.push('read-one')

        return readOne()
      },
      fileTransferDownloadOne: async () => {
        calls.push('download')

        return { saved: false }
      },
    },
  },
})
mock.module('../components/ui/toast.ts', {
  namedExports: {
    toast: {
      error() {
        errorToasts++
      },
      apiError() {
        errorToasts++
      },
    },
  },
})
mock.module('react', {
  namedExports: {
    useRef: (initial: unknown) => {
      const index = cursor++

      slots[index] ??= { current: initial }

      return slots[index]
    },
    useState: (initial: unknown) => {
      const index = cursor++

      if (!(index in slots)) slots[index] = initial

      return [
        slots[index],
        (value: unknown) => {
          slots[index] = typeof value === 'function' ? value(slots[index]) : value
        },
      ]
    },
    useEffect: (next: () => (() => void) | undefined, deps: unknown[]) => {
      if (dependencies && deps.every((value, index) => Object.is(value, dependencies![index])))
        return
      cleanup?.()
      dependencies = deps
      effect = next
    },
  },
})
const { useRuntimeFiles } = await import('./useRuntimeFiles.ts')
const settle = () => new Promise((resolve) => setImmediate(resolve))

function render(active = true, refreshKey = 0, filePath?: string) {
  cursor = 0
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Test harness runs the hook with mocked React scheduling.
  const value = useRuntimeFiles('team', 'session', active, refreshKey, filePath)

  if (effect) {
    const next = effect

    effect = undefined
    cleanup = next()
  }

  return value
}
function reset() {
  cleanup?.()
  cleanup = undefined
  effect = undefined
  dependencies = undefined
  slots.length = 0
  calls = []
  listed = []
  transferMaxBytes = []
  errorToasts = 0
  readOne = async () => new TextEncoder().encode('%PDF')
  resolveConversation = async () => ({ runtimeId: 'runtime', runtimeLabel: 'Local' })
  list = async () => ({ entries: [], truncated: false })
  read = async () => ({ name: 'report.txt', data: 'aGk=', size: 2 })
  transfer = async () => ({
    groupId: 'g',
    fileId: 'f',
    fileName: 'clip.mp4',
    size: 46_000_000,
    url: 'https://store/clip',
  })
  linkedTransfer = async () => ({ ...(await transfer()), origin: 'this-computer' })
}

for (const name of [
  'clip.mp4',
  'clip.MOV',
  'clip.webm',
  'sound.mp3',
  'sound.wav',
  'photo.png',
  'slides.pdf',
]) {
  test(`a linked ${name} uses local lookup and retains its actual source`, async () => {
    reset()
    read = async () => {
      throw tooLarge()
    }
    const path = `/outside-workspace/space and 中文/${name}`

    try {
      render(true, 0, path)
      await settle()
      const result = render(true, 0, path)

      assert.ok(result.media)
      assert.equal(result.source?.label, 'This computer')
      assert.equal(result.source?.local, true)
      assert.ok(calls.includes('linked-transfer'))
      assert.ok(!calls.includes('transfer'))
      // Refresh repeats the same local lookup; navigating the runtime does not.
      result.refresh()
      render(true, 0, path)
      await settle()
      assert.equal(calls.filter((call) => call === 'linked-transfer').length, 2)
      render(true, 0, path).openFile('another.mp4')
      render(true, 0, path)
      await settle()
      assert.ok(calls.includes('transfer'))
      assert.equal(render(true, 0, path).source?.local, undefined)
    } finally {
      cleanup?.()
    }
  })
}

// A workspace tab carries an empty filter until a chat link names a file, and
// the backend rejects an empty `path` with a 400 the pane shows as a failure.
for (const opened of [undefined, '']) {
  test(`Files opened with ${JSON.stringify(opened)} lists the workspace root`, async () => {
    reset()
    render(true, 0, opened)
    await settle()
    assert.deepEqual(listed, ['/workspace'])
    assert.deepEqual(render(true, 0, opened).directory, { entries: [], truncated: false })
  })
}

test('a linked file absent on this computer keeps the runtime source', async () => {
  reset()
  linkedTransfer = async () => ({ ...(await transfer()), origin: 'agent' })
  render(true, 0, '/workspace/clip.mp4')
  await settle()
  assert.equal(render(true, 0, '/workspace/clip.mp4').source?.local, undefined)
  assert.equal(render(true, 0, '/workspace/clip.mp4').source?.label, 'Local')
})

test('leaving linked media while its transfer is pending cannot replace the new preview', async () => {
  reset()
  let finish!: (value: Awaited<ReturnType<typeof linkedTransfer>>) => void

  linkedTransfer = () =>
    new Promise((resolve) => {
      finish = resolve
    })
  const path = '/outside-workspace/clip.mp4'

  render(true, 0, path)
  await settle()
  render(true, 0, path).openFile('report.txt')
  render(true, 0, path)
  await settle()
  finish({ ...(await transfer()), origin: 'this-computer' })
  await settle()
  assert.equal(render(true, 0, path).media, undefined)
  assert.deepEqual(render(true, 0, path).preview, { text: 'hi' })
})

test('a large linked document downloads from the local lookup; played media reuses its transfer', async () => {
  reset()
  read = async () => {
    throw new Error(
      `__ATLAS_API_ERROR__${JSON.stringify({ message: 'big', code: 'file_too_large', details: { origin: 'this-computer' } })}`,
    )
  }
  const path = '/outside-workspace/report.txt'

  render(true, 0, path)
  await settle()
  assert.equal(render(true, 0, path).tooLarge, true)
  assert.equal(render(true, 0, path).source?.label, 'This computer')
  assert.equal(render(true, 0, path).source?.local, true)
  await render(true, 0, path).download()
  assert.deepEqual(calls, ['source', 'linked-read', 'linked-transfer', 'download'])
  reset()
  const clip = '/outside-workspace/clip.mp4'

  render(true, 0, clip)
  await settle()
  await render(true, 0, clip).download()
  assert.deepEqual(calls, ['source', 'linked-transfer', 'download'])
})

test('local linked media over the transfer limit retains the too-large state', async () => {
  reset()
  linkedTransfer = async () => {
    throw tooLarge()
  }
  const path = '/outside-workspace/huge.mp4'

  render(true, 0, path)
  await settle()
  assert.equal(render(true, 0, path).overLimit, true)
  assert.equal(render(true, 0, path).media, undefined)
  assert.ok(!calls.includes('transfer'))
})

test('refresh during preview reloads the visible file and ignores the older response', async () => {
  reset()
  render()
  await settle()
  let finishOld!: (value: { name: string; data: string; size: number }) => void

  read = () =>
    new Promise((resolve) => {
      finishOld = resolve
    })
  render().openFile('report.txt')
  render()
  await settle()
  read = async () => ({ name: 'report.txt', data: 'bmV3', size: 3 })
  render(true, 1)
  await settle()
  assert.deepEqual(render(true, 1).preview, { text: 'new' })
  finishOld({ name: 'report.txt', data: 'b2xk', size: 3 })
  await settle()
  assert.deepEqual(render(true, 1).preview, { text: 'new' })
  assert.equal(render(true, 1).loading, false)
  assert.deepEqual(calls, ['source', 'list', 'source', 'read', 'source', 'read'])
})

test("a Bot's chat reads files from the Bot's own session and computer", async () => {
  reset()
  resolveConversation = async (id) =>
    id === 'session'
      ? { runtimeId: '', runtimeLabel: '', faces: [{ id: 'bot', name: 'Bot', agent: {} }] }
      : { runtimeId: 'bot-computer', runtimeLabel: 'New computer' }
  render()
  await settle()
  const source = render().source

  assert.equal(source?.sessionId, 'bot')
  assert.equal(source?.runtimeId, 'bot-computer')
  assert.deepEqual(calls, ['source', 'source', 'list'])
})

test('an open tab follows a Bot moved off its offline computer on retry', async () => {
  reset()
  let computer = 'old-computer'

  resolveConversation = async (id) =>
    id === 'session'
      ? { runtimeId: '', runtimeLabel: '', faces: [{ id: 'bot', name: 'Bot', agent: {} }] }
      : { runtimeId: computer, runtimeLabel: computer }
  list = async (runtimeId) => {
    if (runtimeId === 'old-computer') throw new Error('offline')

    return { entries: [{ name: 'notes.txt', kind: 'file' as const }], truncated: false }
  }
  render()
  await settle()
  assert.equal(render().source?.runtimeId, 'old-computer')
  assert.equal(render().directory, null)
  computer = 'new-computer'
  render().refresh()
  render()
  await settle()
  assert.equal(render().source?.runtimeId, 'new-computer')
  assert.deepEqual(render().directory?.entries, [{ name: 'notes.txt', kind: 'file' }])
})

test('failed source lookup and missing runtime can retry without remounting', async () => {
  reset()
  resolveConversation = async () => {
    throw new Error('offline')
  }
  render()
  await settle()
  assert.equal(render().loading, false)
  resolveConversation = async () => ({ runtimeId: '', runtimeLabel: '' })
  render().refresh()
  render()
  await settle()
  assert.equal(render().source, null)
  resolveConversation = async () => ({ runtimeId: 'runtime', runtimeLabel: 'Local' })
  render(false)
  render(true)
  await settle()
  assert.equal(render().source?.runtimeId, 'runtime')
  assert.deepEqual(calls, ['source', 'source', 'source', 'list'])
})

test('a conversation without a runtime shows the empty pane without toasting on each load', async () => {
  reset()
  resolveConversation = async () => ({ runtimeId: '', runtimeLabel: '' })
  render(true, 0)
  await settle()
  render(false, 0)
  render(true, 1)
  await settle()
  const pane = render(true, 1)

  assert.equal(pane.source, null)
  assert.equal(pane.loading, false)
  assert.deepEqual(calls, ['source', 'source'])
  assert.equal(errorToasts, 0)
})

test('failed root listing can refresh or retry on tab activation', async () => {
  reset()
  list = async () => {
    throw new Error('offline')
  }
  render()
  await settle()
  assert.equal(render().directory, null)
  render().refresh()
  render()
  await settle()
  list = async () => ({ entries: [], truncated: false })
  render(false)
  render(true)
  await settle()
  assert.deepEqual(render().directory, { entries: [], truncated: false })
  assert.deepEqual(calls, ['source', 'list', 'source', 'list', 'source', 'list'])
})

test('a video plays from the transfer store without trying the inline read', async () => {
  reset()
  render()
  await settle()
  render().openFile('clip.mp4')
  render()
  await settle()
  assert.equal(render().media?.kind, 'video')
  assert.equal(render().media?.url, 'https://store/clip')
  assert.deepEqual(calls, ['source', 'list', 'source', 'transfer'])
})

test('an image too large to read inline is transferred; non-media files over 5 MiB offer download', async () => {
  reset()
  read = async () => {
    throw tooLarge()
  }
  render()
  await settle()
  render().openFile('photo.png')
  render()
  await settle()
  assert.equal(render().media?.kind, 'image')
  transfer = async () => {
    throw tooLarge()
  }
  render().openFile('dump.bin')
  render()
  await settle()
  assert.equal(render().media, undefined)
  assert.equal(render().tooLarge, true)
  assert.deepEqual(transferMaxBytes, [undefined, 5 * 1024 * 1024])
  assert.deepEqual(calls, [
    'source',
    'list',
    'source',
    'read',
    'transfer',
    'source',
    'read',
    'transfer',
  ])
})

test('a remote text file between 750 KiB and 5 MiB previews via transfer and reuses it for download', async () => {
  reset()
  read = async () => {
    throw tooLarge()
  }
  transfer = async () => ({
    groupId: 'g-large',
    fileId: 'f-large',
    fileName: 'report.md',
    size: 1_200_000,
    url: 'https://store/report',
  })
  readOne = async () => new TextEncoder().encode('# Large report\nbody')
  render()
  await settle()
  render().openFile('report.md')
  render()
  await settle()
  await settle()
  assert.deepEqual(render().preview, { text: '# Large report\nbody' })
  assert.equal(render().tooLarge, undefined)
  assert.deepEqual(transferMaxBytes, [5 * 1024 * 1024])
  await render().download()
  assert.deepEqual(calls, ['source', 'list', 'source', 'read', 'transfer', 'read-one', 'download'])
})

test('a remote binary file between 750 KiB and 5 MiB shows preview unavailable and download reuses its transfer', async () => {
  reset()
  read = async () => {
    throw tooLarge()
  }
  transfer = async () => ({
    groupId: 'g-bin',
    fileId: 'f-bin',
    fileName: 'archive.bin',
    size: 900_000,
    url: 'https://store/archive',
  })
  readOne = async () => new Uint8Array([0x00, 0x01, 0x02])
  render()
  await settle()
  render().openFile('archive.bin')
  render()
  await settle()
  await settle()
  assert.equal(render().preview, null)
  assert.equal(render().tooLarge, undefined)
  await render().download()
  assert.deepEqual(calls, ['source', 'list', 'source', 'read', 'transfer', 'read-one', 'download'])
})

test('an older backend ignoring maxBytes skips readOne and falls back to tooLarge', async () => {
  reset()
  read = async () => {
    throw tooLarge()
  }
  transfer = async () => ({
    groupId: 'g-big',
    fileId: 'f-big',
    fileName: 'huge.log',
    size: 6 * 1024 * 1024,
    url: 'https://store/huge',
  })
  render()
  await settle()
  render().openFile('huge.log')
  render()
  await settle()
  await settle()
  assert.equal(render().tooLarge, true)
  assert.equal(render().preview, null)
  assert.ok(!calls.includes('read-one'))
})

test('media over the transfer store limit says so instead of offering download', async () => {
  reset()
  transfer = async () => {
    throw tooLarge()
  }
  render()
  await settle()
  render().openFile('huge.mp4')
  render()
  await settle()
  assert.equal(render().overLimit, true)
  assert.equal(render().tooLarge, false)
})

test('a PDF that finishes after its preview was left releases its blob URL', async () => {
  reset()
  const revoked: string[] = []
  const revoke = mock.method(URL, 'revokeObjectURL', (url: string) => revoked.push(url))
  let finish!: (value: Awaited<ReturnType<typeof transfer>>) => void

  transfer = () =>
    new Promise((resolve) => {
      finish = resolve
    })
  render()
  await settle()
  render().openFile('slides.pdf')
  render()
  await settle()
  render().openFile('report.txt')
  render()
  await settle()
  finish({ groupId: 'g', fileId: 'f', fileName: 'slides.pdf', size: 1, url: 'https://store/pdf' })
  await settle()
  await settle()
  assert.equal(revoked.length, 1)
  assert.ok(revoked[0].startsWith('blob:'))
  assert.equal(render().media, undefined)
  assert.deepEqual(render().preview, { text: 'hi' })
  revoke.mock.restore()
})

test('a PDF is read by the main process, never fetched by the renderer', async () => {
  reset()
  const fetched = mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('Failed to fetch')
  })

  transfer = async () => ({
    groupId: 'g',
    fileId: 'f',
    fileName: 'slides.pdf',
    size: 1,
    url: 'https://store/pdf',
  })
  try {
    render()
    await settle()
    render().openFile('slides.pdf')
    render()
    await settle()
    await settle()
    const result = render()

    assert.equal(result.media?.kind, 'pdf')
    assert.ok(result.media?.url.startsWith('blob:'))
    assert.ok(calls.includes('read-one'))
    assert.equal(fetched.mock.callCount(), 0)
  } finally {
    cleanup?.()
    fetched.mock.restore()
  }
})

test('a rejected preview stays in the file pane instead of toasting on each activation', async () => {
  reset()
  const message =
    'Only files inside the source runtime workspace or this conversation’s home can be previewed.'

  read = async () => {
    throw new Error(`__ATLAS_API_ERROR__${JSON.stringify({ code: 'forbidden_path', message })}`)
  }
  const path = '/outside-workspace/report.txt'

  render(true, 0, path)
  await settle()
  assert.equal(render(true, 0, path).error, message)
  render(false, 0, path)
  render(true, 0, path)
  await settle()
  assert.equal(render(true, 0, path).error, message)
  assert.equal(errorToasts, 0)
})

test('unexpected read failures show a safe retry message instead of raw IPC details', async () => {
  reset()
  read = async () => {
    throw new Error('Internal transport stack trace')
  }
  render(true, 0, '/workspace/report.txt')
  await settle()
  assert.equal(render(true, 0, '/workspace/report.txt').error, 'This file could not be previewed.')
})

test('an inline .docx file under 750 KiB returns docx bytes without transferring', async () => {
  reset()
  const raw = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])

  read = async () => ({
    name: 'brief.docx',
    data: btoa(String.fromCharCode(...raw)),
    size: raw.length,
  })
  render()
  await settle()
  render().openFile('brief.docx')
  render()
  await settle()
  assert.deepEqual(render().preview, { docx: raw })
  assert.deepEqual(calls, ['source', 'list', 'source', 'read'])
})

test('a remote .docx between 750 KiB and 5 MiB previews via transfer and reuses it on download', async () => {
  reset()
  const raw = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02])

  read = async () => {
    throw tooLarge()
  }
  transfer = async () => ({
    groupId: 'g-docx',
    fileId: 'f-docx',
    fileName: 'brief.docx',
    size: 1_200_000,
    url: 'https://store/brief.docx',
  })
  readOne = async () => raw
  render()
  await settle()
  render().openFile('brief.docx')
  render()
  await settle()
  assert.deepEqual(render().preview, { docx: raw })
  assert.deepEqual(transferMaxBytes, [5 * 1024 * 1024])
  await render().download()
  assert.deepEqual(calls, ['source', 'list', 'source', 'read', 'transfer', 'read-one', 'download'])
})

test('a remote .docx over 5 MiB sets tooLarge via preflight without uploading', async () => {
  reset()
  read = async () => {
    throw tooLarge()
  }
  transfer = async () => {
    throw tooLarge()
  }
  render()
  await settle()
  render().openFile('huge.docx')
  render()
  await settle()
  assert.equal(render().tooLarge, true)
  assert.equal(render().overLimit, false)
  assert.equal(render().preview, null)
  assert.deepEqual(transferMaxBytes, [5 * 1024 * 1024])
})

test('a null read of a transferred file keeps preview unavailable with download reuse', async () => {
  reset()
  read = async () => {
    throw tooLarge()
  }
  transfer = async () => ({
    groupId: 'g-null',
    fileId: 'f-null',
    fileName: 'brief.docx',
    size: 1_000_000,
    url: 'https://store/null.docx',
  })
  readOne = async () => null
  render()
  await settle()
  render().openFile('brief.docx')
  render()
  await settle()
  assert.equal(render().preview, null)
  assert.equal(render().error, undefined)
  assert.equal(render().tooLarge, undefined)
  await render().download()
  assert.deepEqual(calls, ['source', 'list', 'source', 'read', 'transfer', 'read-one', 'download'])
})
