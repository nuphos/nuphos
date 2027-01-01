import { expect, test } from 'bun:test'

import { redactTokenShapesSync } from '@/lib/secrets/scan'

import { redactStreamedUpdates } from './streamed-token-redaction'

type Channel = 'text' | 'thought'

function stream(channel: Channel = 'text') {
  let shown = ''
  const live = redactStreamedUpdates((update) => {
    if (update.kind === 'text') shown += update.text
    else if (update.kind === 'agent' && update.update.kind === 'thought')
      shown += update.update.text
  })

  return {
    push(text: string) {
      live.deliver(
        channel === 'text'
          ? { kind: 'text', text }
          : { kind: 'agent', update: { kind: 'thought', text } },
      )

      return shown
    },
    tool() {
      live.deliver({
        kind: 'agent',
        update: { kind: 'tool', toolCallId: 't', title: 'Read', status: 'completed' },
      } as never)
    },
    end() {
      live.flush()

      return shown
    },
  }
}

function streamed(chunks: string[], channel?: Channel): string {
  const live = stream(channel)

  for (const chunk of chunks) live.push(chunk)

  return live.end()
}

const body = (length: number) => 'Zx9Qa7Lm2'.repeat(Math.ceil(length / 9)).slice(0, length)
const pemLines = Array.from({ length: 6 }, () => body(64)).join('\n')
const pem = (label: string, lines: string) =>
  `-----BEGIN ${label}PRIVATE KEY-----\n${lines}\n-----END ${label}PRIVATE KEY-----`
const pgp = (lines: string) =>
  `-----BEGIN PGP PRIVATE KEY BLOCK-----\n${lines}\n-----END PGP PRIVATE KEY BLOCK-----`

const KEYS: [string, string][] = [
  ['aws-access-key-id', `AKIA${body(16).toUpperCase()}`],
  ['aws-access-key-id', `ASIA${body(16).toUpperCase()}`],
  ['aws-secret', `IQoJb3JpZ2lu${body(80)}+/==`],
  ['aws-secret', `FwoGZXIvYXdz${body(80)}`],
  ['posthog-key', `phx_${body(40)}`],
  ['jwt', `eyJ${body(20)}.${body(60)}.${body(43)}`],
  ['nuphos-token', `nus_${body(20)}-${body(12)}`],
  ['supabase-key', `sbp_${body(40)}`],
  ['supabase-key', `sbp_oauth_${body(40)}`],
  ['supabase-key', `sb_secret_${body(22)}_${body(8)}`],
  ['github-token', `ghp_${body(36)}`],
  ['slack-token', `xoxb-1234567890-${body(24)}`],
  ['instabox-api-key', `ibk_${body(52)}`],
  ['api-key', `sk-${body(32)}-${body(8)}`],
  ['openai', `sk-proj-${body(24)}_${body(24)}`],
  ['anthropic', `sk-ant-api03-${body(40)}-${body(8)}`],
  ['openrouter', `sk-or-v1-${body(48)}`],
  ['pem-private-key', pem('RSA ', pemLines)],
  ['pem-private-key', pem('', body(64))],
  [
    'pem-private-key',
    pem('EC ', `Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,${body(32)}\n\n${pemLines}`),
  ],
  ['pem-private-key', pgp(`\n${pemLines}\n${body(8)}\n=${body(4)}`)],
  ['pem-private-key', pgp(`Version: GnuPG v2\nComment: made up\n\n${pemLines}\n=${body(4)}`)],
]

test.each(KEYS)('%s: a key split anywhere is replaced as in whole text', (kind, key) => {
  const before = 'use '
  const after = ' for this.'
  const whole = `${before}${key}${after}`

  expect(redactTokenShapesSync(whole)).toBe(`${before}[REDACTED:${kind}]${after}`)
  for (const channel of ['text', 'thought'] as const) {
    for (let at = 1; at < whole.length; at++) {
      // A chunk that ends on the first letter, or within the dashes, has already sent those.
      const early = at - before.length
      const most = key.startsWith('-') ? 4 : 1
      const sent = early > 0 && early <= most ? key.slice(0, early) : ''

      expect(streamed([whole.slice(0, at), whole.slice(at)], channel)).toBe(
        `${before}${sent}[REDACTED:${kind}]${after}`,
      )
    }
  }
})

test.each(KEYS)(
  '%s: no part of a key is shown while it arrives a few characters at a time',
  (kind, key) => {
    for (const size of [1, 3, 4]) {
      const live = stream()
      const chunks = `use ${key} now`.match(new RegExp(`[^]{1,${String(size)}}`, 'g')) ?? []

      for (const chunk of chunks) {
        const shown = live.push(chunk)

        const beforeMarker = shown.replace(/\[REDACTED:[a-z-]+\].*$/, '')

        // Of the key itself, at most its first letter or dashes.
        expect(beforeMarker.replace(/^us?e? ?/, '')).toMatch(/^(?:\w|-{1,4})?$/)
      }
      expect(live.end()).toEndWith(`[REDACTED:${kind}] now`)
    }
  },
)

test.each([
  ['aws_secret_access_key = ', ''],
  ['export AWS_SECRET_ACCESS_KEY="', '"'],
  ['"SecretAccessKey": "', '",'],
  [String.raw`{\"SessionToken\": \"`, String.raw`\"}`],
])('a value named by %s is replaced wherever it is split', (name, close) => {
  const value = `${body(30)}/+${body(12)}`
  const whole = `${name}${value}${close}\nnext`
  const expected = `${name}[REDACTED:aws-secret]${close}\nnext`

  expect(redactTokenShapesSync(whole)).toBe(expected)
  for (let at = 1; at < whole.length; at++)
    expect(streamed([whole.slice(0, at), whole.slice(at)])).toBe(expected)
  expect(streamed(Array.from(whole))).toBe(expected)
})

test('a key after an escape, or with an invisible character in it, is replaced when split', () => {
  const key = `ghp_${body(36)}`

  for (const [before, written] of [
    [String.raw`a\n`, key],
    ['x%3D', key],
    ['see ', `${key.slice(0, 12)}\u200B${key.slice(12)}`],
  ] as const) {
    const whole = `${before}${written} done`

    for (let at = before.length + 2; at < whole.length; at++)
      expect(streamed([whole.slice(0, at), whole.slice(at)])).toBe(
        `${before}[REDACTED:github-token] done`,
      )
  }
})

// The first characters of a key may be shown in front of its marker.
const unmarked = (text: string) =>
  text.replace(/\b\w\[REDACTED:/g, '[REDACTED:').replace(/(?<!-)-{1,4}\[REDACTED:/g, '[REDACTED:')

test('ordinary text is shown as it arrives', () => {
  const prose =
    'The session token is read from the secret store, so ask for sk-learn or a risk-free key. ' +
    'In Asia, physical nodes use ghosts; `sessionToken: string` is a type and sbt is a tool.\n' +
    '| a | b |\n|---|---|\n| 1 | 2 |\n\n---\n\ncommit 0f9d0c1e2b3a49586776859403a2b1c0d9e8f701\n'
  const live = stream()
  let sent = ''

  for (const word of prose.split(/(?<=\S)(?=\s)/)) {
    sent += word
    // Only a word that itself begins like a key may wait, and only for the next one.
    const waiting = sent.slice(live.push(word).length)

    expect(['', 'sk-learn', 'string', 'string`'].includes(waiting)).toBe(true)
  }
  expect(live.end()).toBe(prose)
})

test('writing about a private key block does not hold the text that follows', () => {
  const live = stream()

  live.push('It starts with -----BEGIN PRIVATE KEY----- and')
  expect(live.push(' then come')).toBe('It starts with -----BEGIN PRIVATE KEY----- and then come')
  expect(live.push(' the lines')).toEndWith(' the lines')
  live.push('\n\n-----BEGIN PRIVATE KEY-----\n')
  expect(live.push('- a list item')).toEndWith('- a list item')
})

test('a private key block is replaced however short its lines are', () => {
  for (const width of [4, 8, 16, 19, 20])
    for (const end of ['\n', '\r\n', '\\n', '\n> ']) {
      const lines = (body(250).match(new RegExp(`.{1,${width}}`, 'g')) ?? []).join(end)
      const block = `-----BEGIN PRIVATE KEY-----${end}${lines}${end}-----END PRIVATE KEY-----`

      for (const size of [1, 5, 40]) {
        const pieces = `use ${block} done`.match(new RegExp(`[^]{1,${size}}`, 'g')) ?? []

        expect(streamed(pieces)).toMatch(/^use -{0,4}\[REDACTED:pem-private-key\] done$/)
      }
    }
})

test.each([17_000, 60_000])('a private key block of %i characters is replaced', (length) => {
  const lines = `${body(64)}\n`.repeat(Math.ceil(length / 65))
  const block = pgp(`\n${lines}=${body(4)}`)

  for (const text of [block, block.replaceAll('\n', '\\n')])
    for (const size of [90, 1000]) {
      const pieces = `use ${text} done`.match(new RegExp(`[^]{1,${size}}`, 'g')) ?? []

      expect(streamed(pieces)).toBe('use [REDACTED:pem-private-key] done')
    }
})

test('an unfinished key shape is shown when the turn ends', () => {
  expect(streamed(['the prefix is ', 'sk-', 'proj'])).toBe('the prefix is sk-proj')
  expect(streamed(['-----BEGIN PRIVATE KEY-----\n', body(64)])).toBe(
    `-----BEGIN PRIVATE KEY-----\n${body(64)}`,
  )
})

test('a run far longer than any key is not waited for', () => {
  const live = stream()

  live.push('sk-')
  // Large pieces: every push reads the held text again, which adds up to seconds in small ones.
  for (let i = 0; i < 20; i++) live.push('aB3d'.repeat(100))
  expect(live.push('aB3d'.repeat(100))).toBe('[REDACTED:api-key]')
})

test('invisible characters count towards how much text is waited for', () => {
  const hidden = '\u200B'.repeat(1000)

  for (const [opening, most] of [
    ['sk-', 8192],
    ['-----BEGIN PRIVATE KEY-----', 65_536],
  ] as const) {
    const live = stream()
    let sent = opening
    let waiting = 0

    live.push(opening)
    for (let i = 0; i < 100; i++) {
      sent += hidden
      waiting = Math.max(waiting, sent.length - live.push(hidden).length)
    }
    expect(waiting).toBeLessThanOrEqual(most)
    expect(waiting).toBeGreaterThan(most - 1000)
    expect(live.end()).toBe(sent)
  }
})

test.each(KEYS)('%s: a key next to or around an invisible character is replaced', (kind, key) => {
  const middle = Math.floor(key.length / 2)

  for (const [before, whole] of [
    ['use x\u200B', `use x\u200B${key}`],
    ['use ', `use ${key.slice(0, middle)}\u200B${key.slice(middle)}`],
    ['use ', `use \u200B${key}`],
  ] as const) {
    const all = redactTokenShapesSync(`${whole} done`)

    expect(all).toContain(`[REDACTED:${kind}] done`)
    for (const size of [1, 3, 14]) {
      const live = stream()

      for (let at = 0; at < whole.length; at += size) live.push(whole.slice(at, at + size))
      live.push(' done')
      // At most the first letter or dashes of the key come before the marker.
      const lead = live.end().split(`[REDACTED:${kind}] done`)[0] ?? ''

      expect(lead.replaceAll('\u200B', '')).toStartWith(before.replaceAll('\u200B', ''))
      expect(lead.length - before.length).toBeLessThanOrEqual(5)
    }
  }
})

test('a key around an invisible character is replaced when its end looks like another key', () => {
  const key = `sb_secret_${body(17)}\u200BIQoJb3JpZ2lu`

  for (let at = 11; at <= key.length; at++) {
    const shown = streamed([key.slice(0, at), key.slice(at), '+', ' done'])

    expect(shown).toBe(redactTokenShapesSync(`${key}+ done`))
  }
})

test('two whole keys with an invisible character between them are both replaced', () => {
  const pairs = [
    [`phx_${body(32)}`, `sk-${body(32)}`],
    [`ghp_${body(36)}`, `nus_${body(32)}`],
    [`sb_secret_${body(31)}`, `sk-proj-${body(40)}`],
    [`phx_${body(20)}\u200B${body(12)}`, `ghp_${body(36)}`],
  ]

  for (const [first = '', second = ''] of pairs) {
    const both = `${first}\u200B${second}`

    for (const size of [1, 3, 7, 20])
      expect(streamed(both.match(new RegExp(`.{1,${String(size)}}`, 'gu')) ?? [])).not.toContain(
        body(9),
      )
    for (let at = 1; at < both.length; at++)
      expect(streamed([both.slice(0, at), both.slice(at), ' done'])).not.toContain(body(9))
  }
})

test('a key whose end looks like the start of another is replaced whole at the end of a turn', () => {
  const key = `sk-${'A1'.repeat(12)}-IQoJb3JpZ2luTAIL+`

  // A first letter alone is shown.
  for (let at = 2; at <= key.length; at++)
    expect(streamed([key.slice(0, at), key.slice(at)])).toBe('[REDACTED:api-key]+')
})

test('a key whose end only the next characters show is replaced in front of another', () => {
  const text = 'x xoxb--m6e9uYGd-sb_secret_tUBIukK06nkcNjIGAu2deRUN'

  expect(streamed(text.match(/.{1,5}/g) ?? [])).toBe(
    'x [REDACTED:slack-token][REDACTED:supabase-key]',
  )
})

test('a name or a private key block split by an invisible character and a tool call goes on', () => {
  const [, block = ''] = KEYS.find(([kind]) => kind === 'pem-private-key') ?? []
  const secret = 'wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEYab'

  for (const [opening, text] of [
    [21, `aws_secret_access_key = ${secret}`],
    [11, block],
  ] as const)
    for (let hidden = 1; hidden < opening; hidden++)
      for (let at = 1; at < opening; at++) {
        const live = stream()
        const pieces = Array.from(text.slice(0, opening), (char, index) =>
          index === hidden ? `\u200B${char}` : char,
        )

        live.push(pieces.slice(0, at).join(''))
        live.tool()
        live.push(pieces.slice(at).join('') + text.slice(opening))
        live.push(' done')
        expect(live.end()).not.toContain(text.slice(opening + 5, opening + 30))
      }
})

test('a named value is replaced however many spaces stand in front of it', () => {
  const secret = 'wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEYab'

  for (const name of ['aws_secret_access_key', '"SecretAccessKey"'])
    for (const [before, after] of [
      [0, 70],
      [70, 1],
      [300, 300],
    ] as const) {
      const start = `${name}${' '.repeat(before)}=${' '.repeat(after)}`

      for (const pieces of [
        [start, secret],
        [start + secret.slice(0, 5), secret.slice(5)],
        [...((start + secret).match(/[^]{1,7}/g) ?? [])],
      ])
        expect(streamed([...pieces, ' done'])).toBe(`${start}[REDACTED:aws-secret] done`)
    }
})

test('random splits of keys among text show what a whole scan shows', () => {
  let seed = 7
  const random = (below: number) => {
    seed = (seed * 48_271) % 2_147_483_647

    return seed % below
  }
  const filler = ['the ', 'a-b ', 'risk ', '"x": ', '\n', '(', ') ', 'https://a.test/s?k=', 'ph ']

  for (let round = 0; round < 300; round++) {
    const parts = Array.from({ length: 12 }, () =>
      random(3)
        ? (filler[random(filler.length)] ?? '')
        : `${KEYS[random(KEYS.length)]?.[1] ?? ''} `,
    )
    const whole = parts.join('')
    const chunks: string[] = []

    for (let at = 0; at < whole.length;) {
      const size = 1 + random(12)

      chunks.push(whole.slice(at, at + size))
      at += size
    }

    expect(unmarked(streamed(chunks))).toBe(unmarked(redactTokenShapesSync(whole)))
  }
}, 30_000) // About 28,000 chunks: a loaded CI runner needs more than the default 5 s.

test.each(KEYS)('%s: a key that begins a new message is replaced', (kind, key) => {
  for (let at = 6; at <= key.length; at++) {
    let shown = ''
    const live = redactStreamedUpdates((update) => {
      if (update.kind === 'text') shown += update.text
    })

    live.deliver({ kind: 'text', text: 'Working', messageId: 'm1' })
    live.deliver({ kind: 'text', text: key.slice(0, at), messageId: 'm2' })
    live.deliver({ kind: 'text', text: `${key.slice(at)} done`, messageId: 'm2' })
    live.flush()
    expect(shown).toBe(`Working[REDACTED:${kind}] done`)
  }
})

/** What a turn shows with a tool call, written `|`, between its pieces of text. */
function aroundTools(chunks: string[]): string {
  let shown = ''
  const live = redactStreamedUpdates((update) => {
    if (update.kind === 'text') shown += update.text
    else shown += '|'
  })

  for (const [index, text] of chunks.entries()) {
    if (index > 0)
      live.deliver({
        kind: 'agent',
        update: { kind: 'tool', toolCallId: 't', title: 'Read', status: 'completed' },
      } as never)
    live.deliver({ kind: 'text', text })
  }
  live.flush()

  return shown
}

test.each(KEYS)('%s: a key right after a tool call, or split by one, is replaced', (kind, key) => {
  expect(aroundTools(['Working', `${key} done`])).toBe(`Working|[REDACTED:${kind}] done`)
  for (let at = 1; at < key.length; at++) {
    const start = key.slice(0, at)
    const shown = aroundTools([`use ${start}`, `${key.slice(at)} done`])
    // Letters that read as a word did not wait for the end of the tool call.
    const early = /^[A-Za-z_-]+$/.test(start) && shown.startsWith(`use ${start}|`)
    const rest = early ? shown.replace(`${start}|`, '') : unmarked(shown.replace('|', ''))

    expect(rest).toBe(`use [REDACTED:${kind}] done`)
  }
})

test('a key without a digit is replaced when a tool call splits it', () => {
  const letters = 'AbCdEf'.repeat(6)

  for (const start of ['ghp_', 'gh', 'sk-', 'sk-proj-', 'nus_', 'phx_', 'sbp_', 'xoxb-']) {
    const opening = start === 'gh' ? 'ghp_' : start
    const rest = opening.slice(start.length) + letters

    for (const after of ['', ' done', '.', '\n'])
      for (const size of [1, 5, 99]) {
        const live = stream()

        live.push(`use ${start}`)
        live.tool()
        for (let at = 0; at < rest.length; at += size) live.push(rest.slice(at, at + size))
        if (after) live.push(after)
        const shown = live.end()

        expect(shown).toMatch(/\[REDACTED:[a-z-]+\]/)
        expect(shown).not.toContain('AbCd')
        expect(shown.endsWith(`]${after}`)).toBe(true)
      }
  }
})

test('a whole key without a digit is replaced before a tool call', () => {
  const letters = 'AbCdEf'.repeat(6)

  for (const start of ['ghp_', 'sk-', 'nus_', 'phx_', 'sbp_', 'xoxb-'])
    for (const chunks of [[`${start}${letters}`], [start, letters], [`${start}AbCdEf`, letters]]) {
      const live = stream()

      live.push('use ')
      for (const chunk of chunks) live.push(chunk)
      live.tool()
      live.push(' done')

      expect(live.end()).toMatch(/^use \[REDACTED:[a-z-]+\] done$/)
    }
})

test('a key goes on after more invisible characters than the text looked back at', () => {
  const rest = `hp_${body(36)}`

  for (const [hidden, count] of [
    ['\u200B', 65],
    ['\u200B\u00AD', 500],
  ] as const) {
    const pieces = Array.from({ length: count }, () => hidden)

    expect(streamed([`use g${pieces.join('')}`, `${rest} done`])).not.toContain(body(12))
    expect(streamed(['use g', ...pieces, `${rest} done`])).not.toContain(body(12))
  }
})

test('a key with an invisible character in it is replaced when a tool call splits it', () => {
  for (const key of ['ghp_QwErTyUiOpAsDfGhJkLzXcVbNmqWeRtYuIoP', `sk-${body(29)}Kd4`])
    for (let at = 3; at < key.length; at++)
      for (const hidden of [1, 4, 5, 12]) {
        const whole = `${key.slice(0, hidden)}\u200B${key.slice(hidden)}`
        const live = stream()

        live.push(`use ${whole.slice(0, at)}`)
        live.tool()
        for (const char of whole.slice(at)) live.push(char)
        live.push(' done')
        const shown = live.end()

        expect(shown).toMatch(/\[REDACTED:[a-z-]+\] done$/)
        expect(shown).not.toContain(key.slice(-9))
      }
})

test('a key goes on after a piece of only invisible characters behind a tool call', () => {
  for (const again of [false, true]) {
    const live = stream()

    live.push('a.s')
    live.tool()
    live.push('\u200B')
    if (again) live.tool()
    for (const char of `k-${body(30)}`) live.push(char)
    live.push(' done')

    expect(live.end()).toMatch(/^a\.s\u200B?\[REDACTED:api-key\] done$/)
  }
})

test('a key goes on after any number of invisible characters behind a tool call', () => {
  const hidden = '\u200B'.repeat(9000)

  for (const pieces of [
    [hidden, body(36)],
    ['QwEr', hidden, body(32)],
    ['QwEr', hidden, 'TyUi', hidden, hidden, 'OpAsDfGhJkLzXcVbNmqWeRtYuIoP'],
  ]) {
    const live = stream()

    live.push('use ghp_')
    live.tool()
    for (const piece of pieces) live.push(piece)
    live.push(' done')

    expect(live.end()).toMatch(/^use ghp_[QwErTyUi\u200B]*\[REDACTED:github-token\] done$/)
  }
})

test('a key without a digit is replaced before many invisible characters', () => {
  const letters = 'AbCdEf'.repeat(6)

  for (const count of [513, 9000]) {
    const hidden = '\u200B'.repeat(count)

    for (const pieces of [
      [letters + hidden],
      [letters, hidden],
      [letters.slice(1) + hidden, 'f'],
    ]) {
      const live = stream()

      live.push('use ghp_')
      live.tool()
      for (const piece of pieces) live.push(piece)
      live.push(' done')
      const shown = live.end().replaceAll('\u200B', '')

      expect(shown).toContain('[REDACTED:github-token]')
      if (count === 513) expect(shown).toBe('use [REDACTED:github-token] done')
    }
  }
})

test('a value is replaced when a key in front of its name was replaced with the name', () => {
  const value = 'wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEYab'
  // An invisible character, or one that the key may itself hold, joins the two.
  const keys = [
    `sk-${'A1'.repeat(15)}\u200B`,
    `sk-${'A1'.repeat(15)}-`,
    `secretaccesskey=${'A1'.repeat(20)}\u200B`,
    `secretaccesskey=${'A1'.repeat(20)}/`,
  ]

  const name = 'aws_secret_access_key'
  const starts = [
    ...keys.map((key) => key + name),
    // Such a character may also stand in the name.
    `${keys[1]}aws_secret_ac\u200Bcess_key`,
    `${keys[3]}aws_\u200Bsecret_access_key`,
  ]

  for (const start of starts) {
    for (const between of [' = ', '=', '": "', `${' '.repeat(70)}= `]) {
      const text = `${start}${between}`

      for (const pieces of [[text], [text.slice(0, 60), text.slice(60)], text.split('')]) {
        for (const tool of [false, true]) {
          const live = stream()

          for (const piece of pieces) live.push(piece)
          if (tool) live.tool()
          live.push(value)
          live.push(' done')

          const shown = live.end()

          expect(shown).not.toContain(value.slice(-9))
          // The stored transcript scans what was shown.
          expect(redactTokenShapesSync(shown)).not.toContain(value.slice(-9))
        }
      }
    }
  }
})

test('a key is replaced after an escape that a tool call splits', () => {
  for (const escape of ['\\n', '\\u003d', '%3D', '%253D']) {
    for (const key of [`sk-${'A1'.repeat(15)}`, `aws_secret_access_key=${'A1'.repeat(20)}`]) {
      for (let at = 1; at < escape.length; at++) {
        const rest = `${escape.slice(at)}${key} done`

        for (const pieces of [[rest], rest.split('')]) {
          for (const tools of [1, 2]) {
            const live = stream()

            live.push(`first${escape.slice(0, at)}`)
            live.tool()
            pieces.forEach((piece, index) => {
              if (index > 0 && index < tools) live.tool()
              live.push(piece)
            })

            expect(live.end()).not.toContain('A1A1')
          }
        }
      }
    }
  }
})

test('a value is replaced when a tool call splits its name behind another value', () => {
  const value = 'wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEYab'
  const start = `aws_session_token=${'A1'.repeat(10)}/`
  const text = `${start}aws_secret_access_key = ${value} done`

  for (let at = start.length; at < text.length - 5; at++) {
    const live = stream()

    live.push(text.slice(0, at))
    live.tool()
    live.push(text.slice(at))

    expect(live.end()).not.toContain(value.slice(-9))
  }
})

test('a key that a second tool call splits where it could be complete is replaced as one', () => {
  const live = stream()

  live.push('xoxb-mqh')
  live.tool()
  live.push('Dbaeahei')
  live.tool()
  live.push('QjQUYGjSQqeGaoMsYkjdhNoA done')

  expect(live.end()).toBe('[REDACTED:slack-token] done')
})

test('invisible characters after a word and a tool call are not waited for without end', () => {
  const live = stream()
  let sent = 'use sk-learn'

  live.push(sent)
  live.tool()
  for (let i = 0; i < 40; i++) {
    sent += '\u200B'.repeat(500)
    expect(sent.length - live.push('\u200B'.repeat(500)).length).toBeLessThanOrEqual(8192)
  }
  expect(live.end()).toBe(sent)
})

test('capitals after the first words of a private key block are not waited for', () => {
  const live = stream()
  let sent = '-----BEGIN '

  live.push(sent)
  for (let i = 0; i < 500; i++) {
    sent += 'A'.repeat(100)
    expect(sent.length - live.push('A'.repeat(100)).length).toBeLessThan(200)
  }
  expect(live.end()).toBe(sent)
})

test('a private key block is replaced when tool calls split its first line several times', () => {
  const [, block = ''] = KEYS.find(([kind]) => kind === 'pem-private-key') ?? []

  for (const size of [1, 2, 3, 4]) {
    const opening = block.slice(0, 20).match(new RegExp(`.{1,${String(size)}}`, 'g')) ?? []
    const shown = aroundTools(['see `', ...opening, block.slice(20), ' done'])

    expect(unmarked(shown.replaceAll('|', ''))).toBe('see `[REDACTED:pem-private-key] done')
  }
})

test('a named value is replaced when a tool call splits it or its name', () => {
  const name = 'aws_secret_access_key = '
  const whole = `${name}${body(44)} done`

  for (let at = 2; at < name.length + 44; at++)
    expect(aroundTools([whole.slice(0, at), whole.slice(at)]).replace('|', '')).toBe(
      `${name}[REDACTED:aws-secret] done`,
    )
})

test('a name in the middle of a longer word does not name a value, however it is split', () => {
  const whole = `xsecretaccesskey = ${body(60)} done`

  expect(redactTokenShapesSync(whole)).toBe(whole)
  for (const size of [1, 2, 3, 4, 7, 11])
    expect(streamed(whole.match(new RegExp(`[^]{1,${String(size)}}`, 'g')) ?? [])).toBe(whole)
})

test.each([
  'R2_SECRET_ACCESS_KEY=',
  'JOURNAL_AWS_SECRET_ACCESS_KEY=',
  'NUPHOS_FILE_TRANSFER_S3_SECRET_ACCESS_KEY=',
  'TF_VAR_secret_access_key = ',
  'MY_SESSION_TOKEN=',
  '{"name":"AWS_SECRET_ACCESS_KEY","value":"',
  '- name: AWS_SECRET_ACCESS_KEY\n  value: ',
  'deploy --secret-access-key ',
  `"name": "AWS_SECRET_ACCESS_KEY",\n${' '.repeat(80)}"value": "`,
])('a value after %j is replaced however it is split', (name) => {
  const whole = `${name}${body(44)} done`
  const shown = `${name}[REDACTED:aws-secret] done`

  expect(redactTokenShapesSync(whole)).toBe(shown)
  for (const size of [1, 2, 3, 4, 7, 11, 64])
    expect(streamed(whole.match(new RegExp(`[^]{1,${String(size)}}`, 'g')) ?? [])).toBe(shown)
})

test('words that begin like a key neither wait for the end of a tool call nor change what follows', () => {
  const words = ['use sk-learn', 'ask', 'the prefix is sk-', 'AK', 'phx', 'sessionToken: string']

  for (const before of words)
    for (const next of ['Implementation of this', 'SecretAccess', '檢查中。', 'OK.', 'done'])
      for (const size of [1, 3, 99]) {
        const pieces = next.match(new RegExp(`.{1,${String(size)}}`, 'gu')) ?? []
        let shown = ''
        const live = redactStreamedUpdates((update) => {
          if (update.kind === 'text') shown += update.text
          else shown += '|'
        })
        const tool = () => {
          live.deliver({
            kind: 'agent',
            update: { kind: 'tool', toolCallId: 't', title: 'Read', status: 'completed' },
          } as never)
        }

        live.deliver({ kind: 'text', text: before })
        tool()
        for (const text of pieces) live.deliver({ kind: 'text', text })
        tool()
        live.flush()
        expect(shown).toBe(`${before}|${next}|`)
      }
})

test('sealed text goes out whole, whatever its last letters spell', () => {
  const endings = ['-sk', '-gh', '-sk-', '-xoxb-1', '-AKIA', '-sbp_', 'sk', '-----']

  for (const ending of endings) {
    const first = `e2e1.1.${body(60)}${ending}`
    const second = `e2e1.1.sk-${body(12)}-${body(50)}${ending}`
    const seen: string[] = []
    const live = redactStreamedUpdates((update) => {
      if (update.kind === 'text') seen.push(update.text)
    })

    for (const text of [first, second, first]) live.deliver({ kind: 'text', text })
    live.flush()
    expect(seen).toEqual([first, second, first])
  }
})

test('a long run that repeats how a key begins is read once', () => {
  const openings = ['sk-', 'eyJ-', 'nus_-', 'xoxb-', 'IQoJb3JpZ2lu/', 'sessiontoken=', 'e2e1.']

  for (const opening of openings) {
    for (const end of ['.', '/', '!']) {
      const text = opening.repeat(Math.ceil(60_000 / opening.length)) + end
      const start = performance.now()

      expect(streamed([text])).toBe(redactTokenShapesSync(text))
      // Read again from each opening, it takes many seconds.
      expect(performance.now() - start).toBeLessThan(2000)
    }
  }
})
