import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import * as observability from '@/lib/observability'
import * as arriving from '@/lib/secrets/arriving'
import * as merge from '@/lib/secrets/scan-merge'
import * as scan from '@/lib/secrets/scan-sync'
import * as view from '@/lib/secrets/scan-view'
import * as codes from '@/lib/secrets/terminal-codes'
import { body } from '@/lib/secrets/terminal-codes.fixture'

import { failClosed, UNCHECKED } from './fail-closed-text'
import { logRedactionFailure } from './redaction-failure'
import * as signed from './signed-token-redaction'
import * as shapes from './streamed-key-shapes'
import { streamedKeyShapes } from './streamed-keys'
import { redactStreamedUpdates } from './streamed-token-redaction'
import * as owners from './text-owners'

import type { OpenAbSessionUpdate } from './openab-acp-updates'

const tool = {
  kind: 'agent',
  update: { kind: 'tool', toolCallId: 't1', title: 'Read', status: 'completed' },
} as OpenAbSessionUpdate

const KEY = `ghp_${body(36)}`
const AWS = `AKIA${body(16).toUpperCase()}`
const JWT = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ${body(40)}.${body(43)}`
// Whole keys, keys in parts, with codes and invisible characters. `|` is where another update comes.
const TEXTS: string[][] = [
  [`one ${KEY} two`, ' three'],
  [`one ${KEY.slice(0, 9)}`, KEY.slice(9, 20), KEY.slice(20), ' two'],
  [`one ${KEY.slice(0, 9)}\u001b[31m`, KEY.slice(9, 20), `${KEY.slice(20)}\u001b[m two`, ' three'],
  [`\u001b[m${AWS} ${KEY} ${AWS}`, ' and ', KEY],
  [`see ${KEY.slice(0, 9)}`, '|', KEY.slice(9), ' two'],
  [`one ${JWT.slice(0, 30)}`, JWT.slice(30, 80), JWT.slice(80), ' two'],
  [`aws_secret_access_key\u001b[m = `, body(40).slice(0, 15), body(40).slice(15), ' two'],
  [`one ${KEY.slice(0, 12)}\u200b${KEY.slice(12)}`, ' two'],
  // Cut off by the end of the turn.
  [`one ${JWT.slice(0, 60)}`],
  [`one \u001b[m${KEY}`],
]
// What the reading and showing of streamed text calls on the way.
const CALLS: [string, object][] = [
  ['findTokenShapesSync', scan],
  ['replaceFindings', scan],
  ['mergeFindings', merge],
  ['redactArrivingShapes', arriving],
  ['shapeGoesOn', arriving],
  ['shownContext', arriving],
  ['withoutHidden', view],
  ['codesIn', codes],
  ['withoutCodes', codes],
  ['codeSoFar', codes],
  ['hasCode', codes],
  ['commonPrefix', owners],
  ['readsOnAlike', shapes],
  ['redactSignedTokens', signed],
  ['redactLastTokens', signed],
  ['cutOffToken', signed],
]

let log: ReturnType<typeof spyOn>

beforeEach(() => {
  log = spyOn(console, 'error').mockImplementation(() => null)
})
afterEach(() => {
  log.mockRestore()
})

const shownText = (update: OpenAbSessionUpdate): string => {
  if (update.kind === 'text') return update.text

  return update.kind === 'agent' && update.update.kind === 'thought' ? update.update.text : ''
}

/** What is shown of `chunks` when call number `at` of `name` throws, and whether it came to that. */
function shownWithout(chunks: string[], [name, module]: [string, object], at: number) {
  const target = module as Record<string, (...args: unknown[]) => unknown>
  const original = target[name]!
  let calls = 0
  let shown = ''
  // An update that is not text and cannot be checked does not arrive: its error goes to the caller.
  let refused = false
  let textThrew = false
  const spy = spyOn(target, name).mockImplementation((...args: unknown[]) => {
    if (++calls === at) throw new RangeError(`too much: ${args.join()}`)

    return original(...args)
  })

  try {
    const live = redactStreamedUpdates((update) => {
      shown += shownText(update)
    })

    const attempt = (run: () => void) => {
      try {
        run()
      } catch {
        return true
      }

      return false
    }

    for (const text of chunks)
      if (text === '|')
        refused =
          attempt(() => {
            live.deliver(tool)
          }) || refused
      else
        textThrew =
          attempt(() => {
            live.deliver({ kind: 'text', text })
          }) || textThrew
    textThrew = attempt(live.flush) || textThrew
    textThrew = attempt(live.flush) || textThrew
  } finally {
    spy.mockRestore()
  }

  return { shown, refused, textThrew, threw: calls >= at }
}

/** Parts of a key that tell it, where not all of it was replaced. */
const partsIn = (shown: string) =>
  [KEY.slice(4), AWS.slice(4), JWT.slice(37), body(40)].flatMap((key) =>
    Array.from({ length: key.length - 5 }, (_, from) => key.slice(from, from + 6)).filter((part) =>
      shown.includes(part),
    ),
  )

test.each(CALLS)(
  'no key is shown when %s throws, at any call, nor when the turn ends',
  (name, module) => {
    let failures = 0

    for (const chunks of TEXTS)
      for (let at = 1; ; at++) {
        const { shown, refused, textThrew, threw } = shownWithout(chunks, [name, module], at)

        if (!threw) break
        failures++
        expect(partsIn(shown)).toEqual([])
        expect(textThrew).toBe(false)
        expect(refused || shown.includes(UNCHECKED)).toBe(true)
      }
    expect(failures).toBeGreaterThan(0)
    // The log names the error and holds nothing of the text.
    expect(partsIn(JSON.stringify(log.mock.calls))).toEqual([])
  },
)

test('text after a failure is dropped up to the end of the turn, other updates arrive', () => {
  const seen: unknown[] = []
  const live = redactStreamedUpdates((update) =>
    seen.push(update.kind === 'text' ? [update.text, update.messageId] : update.kind),
  )
  const text = (value: string, messageId: string) => {
    live.deliver({ kind: 'text', text: value, messageId } as OpenAbSessionUpdate)
  }

  text('first ', 'm1')
  text(`see ${KEY.slice(0, 20)}`, 'm1')
  const spy = spyOn(scan, 'findTokenShapesSync').mockImplementationOnce(() => {
    throw new RangeError('too much')
  })

  expect(() => {
    text(KEY.slice(20, 30), 'm1')
  }).not.toThrow()
  spy.mockRestore()
  text(`${KEY.slice(30)} more`, 'm1')
  live.deliver(tool)
  text('another message', 'm2')
  live.deliver({ kind: 'complete' })
  text(`next turn ${KEY} works`, 'm3')
  live.flush()

  expect(seen.filter((entry) => typeof entry === 'string')).toEqual(['agent', 'complete'])
  const texts = seen.filter((entry) => Array.isArray(entry)) as [string, string][]
  const of = (id: string) => texts.filter(([, from]) => from === id).map(([value]) => value)

  expect(of('m1').join('')).toBe(`first see ${UNCHECKED}`)
  expect(of('m2')).toEqual([])
  expect(of('m3').join('')).toBe('next turn [REDACTED:github-token] works')
})

test('an error of whoever receives the text reaches the caller and shows nothing later', () => {
  for (const chunks of TEXTS)
    for (let at = 1; ; at++) {
      let shown = ''
      let calls = 0
      let thrown = 0
      const live = redactStreamedUpdates((update) => {
        if (++calls === at) throw new Error('receiver')
        if (update.kind === 'text') shown += update.text
      })
      const attempt = (run: () => void) => {
        try {
          run()
        } catch (error) {
          expect(error).toEqual(new Error('receiver'))
          thrown++
        }
      }

      for (const text of chunks)
        attempt(() => {
          live.deliver(text === '|' ? tool : { kind: 'text', text })
        })
      attempt(live.flush)
      attempt(live.flush)
      if (calls < at) break
      expect(thrown).toBe(1)
      expect(partsIn(shown)).toEqual([])
    }
})

test('a stream that throws in any step is replaced, and what it made before that is sent', () => {
  for (const step of ['push', 'boundary', 'flush'] as const) {
    const sent: string[] = []
    let made = 0
    const live = failClosed(
      (emit) => {
        const fails = made++ === 0
        let held = ''
        const run = (name: string) => {
          if (fails && name === step) {
            emit('checked ')
            throw new Error(held)
          }
          if (name === 'flush') emit(held)
        }

        return {
          push(text) {
            held += text
            run('push')
          },
          boundary: () => {
            run('boundary')
          },
          flush: () => {
            run('flush')
          },
        }
      },
      (text) => sent.push(text),
      logRedactionFailure,
    )

    live.push('held')
    live.boundary()
    live.flush()
    live.push('next')
    live.flush()

    expect(sent).toEqual(['checked ', UNCHECKED, 'next'])
  }
})

/** A stream that sends all of its text at the end. */
const heldToTheEnd = (emit: (text: string) => void) => {
  let held = ''

  return {
    push(text: string) {
      held += text
    },
    boundary: () => undefined,
    flush() {
      emit(held)
      held = ''
    },
  }
}

test('the mark is shown and the turn ends when the log line cannot be written', () => {
  const written = spyOn(observability, 'logEvent').mockImplementation(() => {
    throw new RangeError('log')
  })
  const scanned = spyOn(scan, 'findTokenShapesSync').mockImplementationOnce(() => {
    throw new RangeError('too much')
  })
  const seen: string[] = []
  const live = redactStreamedUpdates((update) =>
    seen.push(update.kind === 'text' ? update.text : update.kind),
  )

  try {
    expect(() => {
      live.deliver({ kind: 'text', text: `see ${KEY}` })
      live.deliver({ kind: 'text', text: ' and more' })
      live.deliver({ kind: 'complete' })
    }).not.toThrow()
    expect(written).toHaveBeenCalledTimes(1)
  } finally {
    written.mockRestore()
    scanned.mockRestore()
  }
  expect(seen).toEqual([UNCHECKED, 'complete'])
})

test('no text follows a failure when a new stream cannot be made either', () => {
  const sent: string[] = []
  let made = 0
  const live = failClosed(
    (emit) => {
      made++
      if (made === 2 || made === 3) throw new RangeError('start')
      const stream = heldToTheEnd(emit)

      return made > 1
        ? stream
        : {
            ...stream,
            boundary() {
              throw new RangeError('step')
            },
          }
    },
    (text) => sent.push(text),
    logRedactionFailure,
  )
  const turn = (...texts: string[]) => {
    for (const text of texts) live.push(text)
    live.flush()
  }

  live.push('held')
  expect(() => {
    live.boundary()
    turn('dropped', 'dropped')
  }).not.toThrow()
  expect(sent).toEqual([UNCHECKED])
  // Twice no stream can be made: each of these turns is replaced whole.
  expect(() => {
    turn('second', 'second')
    turn('third', 'third')
  }).not.toThrow()
  expect(sent).toEqual([UNCHECKED, UNCHECKED, UNCHECKED])
  turn('fourth')
  expect(sent).toEqual([UNCHECKED, UNCHECKED, UNCHECKED, 'fourth'])
  expect(log).toHaveBeenCalledTimes(3)
})

test('one piece with 330,000 keys and a code is replaced whole', () => {
  const count = 330_000
  const keys = `${AWS} `.repeat(count)
  const marks = '[REDACTED:aws-access-key-id] '.repeat(count)

  for (const read of [
    (emit: (text: string) => void) => streamedKeyShapes(emit, logRedactionFailure),
    (emit: (text: string) => void) => {
      const live = redactStreamedUpdates((update) => {
        if (update.kind === 'text') emit(update.text)
      })

      return {
        push: (text: string) => {
          live.deliver({ kind: 'text', text })
        },
        flush: live.flush,
      }
    },
  ]) {
    let shown = ''
    const live = read((text) => {
      shown += text
    })

    live.push(`\u001b[m${keys}`)
    live.flush()

    // By their hashes: a difference is too long to print.
    expect(Bun.hash(shown)).toBe(Bun.hash(`\u001b[m${marks}`))
  }
}, 60_000)

test('a key that is told late can have 330,000 keys after it', () => {
  const count = 330_000
  const keys = `${AWS} `.repeat(count)
  let shown = ''
  const live = redactStreamedUpdates((update) => {
    if (update.kind === 'text') shown += update.text
  })

  for (const text of ['https:', '|', `//${'a1b2c3d4e5'.repeat(4)}:x-oauth-`, '|'])
    live.deliver(text === '|' ? tool : { kind: 'text', text })
  live.deliver({ kind: 'text', text: `basic@ \u001b[m${keys}` })
  live.flush()

  expect(shown.includes(AWS.slice(4))).toBe(false)
  expect(shown.includes(UNCHECKED)).toBe(false)
  expect(shown.split('[REDACTED:aws-access-key-id]').length - 1).toBe(count)
}, 60_000)
