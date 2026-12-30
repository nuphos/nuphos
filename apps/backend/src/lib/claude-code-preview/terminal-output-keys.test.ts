import { expect, spyOn, test } from 'bun:test'

import * as scan from '@/lib/secrets/scan-sync'
import * as values from '@/lib/secrets/scan-value'
import { CODES, KEYS } from '@/lib/secrets/terminal-codes.fixture'

import { UNCHECKED } from './fail-closed-text'
import { parseToolUpdate } from './preview-agent-update'
import { redactStreamedUpdates } from './streamed-token-redaction'

const GITHUB = KEYS.find(([kind]) => kind === 'github-token')![1]

/** What one command shows live, and ways to send it more output. */
function command(id = 'call') {
  const shown: { data: string; mode: string }[] = []
  const live = redactStreamedUpdates((update) => {
    if (update.kind === 'agent' && update.update.kind === 'tool' && update.update.terminalOutput)
      shown.push(update.update.terminalOutput)
  })
  const send = (output: unknown, toolCallId = id) => {
    live.deliver({
      kind: 'agent',
      update: parseToolUpdate(toolCallId, { _meta: { terminal_output: output } }),
    })
  }

  return {
    append: (data: string, toolCallId?: string) => {
      send({ data }, toolCallId)
    },
    replace: (data: string) => {
      send(data)
    },
    text: () => shown.map(({ data }) => data).join(''),
    shown,
  }
}

/** Runs `run` with the next key check failing. */
function withFailedCheck(run: () => void) {
  const log = spyOn(console, 'error').mockImplementation(() => null)
  const failing = spyOn(scan, 'findTokenShapesSync').mockImplementationOnce(() => {
    throw new RangeError('too much')
  })

  try {
    run()
  } finally {
    failing.mockRestore()
    log.mockRestore()
  }
}

test('live output that cannot be checked shows one mark, and that command shows no more', () => {
  const { append, text } = command()

  withFailedCheck(() => {
    append(`see ${GITHUB.slice(0, 12)}`)
  })
  append(`${GITHUB.slice(12)} more\n`)
  append('and more\n')

  expect(text()).toBe(UNCHECKED)
})

test('a key is masked when its first half came with an update that could not be checked', () => {
  const { append, text } = command()
  const failing = spyOn(values, 'redactTokenShapesIn').mockImplementationOnce(() => {
    throw new RangeError('too much')
  })

  try {
    expect(() => {
      append(`see ${GITHUB.slice(0, 20)}`)
    }).toThrow(RangeError)
  } finally {
    failing.mockRestore()
  }
  append(`${GITHUB.slice(20)} more\n`)

  expect(text()).toBe('[REDACTED:github-token] more\n')
})

test('another command goes on after live output that cannot be checked', () => {
  const { append, text } = command()

  withFailedCheck(() => {
    append('first ')
  })
  append(`token=${GITHUB} ok\n`, 'other')

  expect(text()).toBe(`${UNCHECKED}token=[REDACTED:github-token] ok\n`)
})

test('output that replaces what could not be checked is checked anew and shown', () => {
  const { append, replace, shown } = command()

  withFailedCheck(() => {
    append('first ')
  })
  replace(`all: ${GITHUB} ok\n`)

  expect(shown.at(-1)).toEqual({ data: 'all: [REDACTED:github-token] ok\n', mode: 'replace' })
})

test.each(Object.entries(CODES))(
  'a key with %s inside is masked in live output, however it is split',
  (_name, code) => {
    const line = `see ${GITHUB.slice(0, 14)}${code}${GITHUB.slice(14)} ok\n`

    for (let at = 1; at < line.length; at++) {
      const { append, text } = command()

      append(line.slice(0, at))
      append(line.slice(at))

      expect(text()).toContain('[REDACTED:github-token]')
      expect(text()).toEndWith(' ok\n')
      expect(text()).not.toContain(GITHUB.slice(4, 14))
      expect(text()).not.toContain(GITHUB.slice(-10))
    }
  },
)

test('live output without keys comes out as it came', () => {
  const { append, text } = command()
  const lines = [`${CODES.color}PASS${CODES.reset} 12 tests\n`, 'done in 3s\n', '100%\n']

  for (const line of lines) append(line)

  expect(text()).toBe(lines.join(''))
})
