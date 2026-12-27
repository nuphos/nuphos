import { expect, test } from 'bun:test'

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
]

const CODES = ['\u001b[32m', '\u001b[1;38;2;10;200;30m', '\u001b(B', String.raw`\u001b[32m`]

test.each(KEYS)(
  '%s: a key after a color code is replaced wherever the text splits',
  (kind, key) => {
    for (const code of CODES) {
      const before = `use ${code}`
      const whole = `${before}${key}\u001b[0m now`

      for (let at = 1; at < whole.length; at++) {
        const shown = streamed([whole.slice(0, at), whole.slice(at)])

        // As with plain text, the first letter or dashes may already have been sent.
        expect(shown.startsWith(before)).toBe(true)
        expect(shown.slice(before.length).replace(/^(?:\w|-{1,4})(?=\[REDACTED)/, '')).toBe(
          `[REDACTED:${kind}]\u001b[0m now`,
        )
      }
    }
  },
)

test.each(KEYS.filter(([kind]) => /^(?:aws-access|posthog|github|slack|instabox)/.test(kind)))(
  '%s: a key in front of an underscore is replaced wherever the text splits',
  (kind, key) => {
    const whole = `use ${key}_ now`

    for (let at = 1; at < whole.length; at++)
      expect(streamed([whole.slice(0, at), whole.slice(at)]).replace(/^use \w(?=\[)/, 'use ')).toBe(
        `use [REDACTED:${kind}]_ now`,
      )
  },
)
