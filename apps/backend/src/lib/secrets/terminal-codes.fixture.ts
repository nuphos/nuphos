export const body = (length: number) => 'Zx9Qa7Lm2'.repeat(Math.ceil(length / 9)).slice(0, length)

const pemLines = Array.from({ length: 3 }, () => body(64)).join('\n')

/** Made-up keys, one or more of each kind. */
export const KEYS: [kind: string, key: string][] = [
  ['aws-access-key-id', `AKIA${body(16).toUpperCase()}`],
  ['aws-secret', `FwoGZXIvYXdz${body(80)}`],
  ['posthog-key', `phx_${body(40)}`],
  ['jwt', `eyJ${body(20)}.${body(60)}.${body(43)}`],
  ['nuphos-token', `nus_${body(20)}-${body(12)}`],
  ['supabase-key', `sbp_${body(40)}`],
  ['github-token', `ghp_${body(36)}`],
  ['slack-token', `xoxb-1234567890-${body(24)}`],
  ['instabox-api-key', `ibk_${body(52)}`],
  ['api-key', `sk-${body(32)}-${body(8)}`],
  ['openai', `sk-proj-${body(24)}_${body(24)}`],
  ['anthropic', `sk-ant-api03-${body(40)}-${body(8)}`],
  ['npm', `npm_${body(36)}`],
  ['gitlab', `glpat-${body(24)}`],
  [
    'pem-private-key',
    `-----BEGIN RSA PRIVATE KEY-----\n${pemLines}\n-----END RSA PRIVATE KEY-----`,
  ],
]

const ESC = '\u001b'

const OCTAL_RESET = String.raw`\033[0m`

/** What a terminal acts on and does not show. */
export const CODES: Record<string, string> = {
  color: `${ESC}[01;31m`,
  'color and erase, as grep prints it': `${ESC}[01;31m${ESC}[K`,
  reset: `${ESC}[m`,
  'colon parameters': `${ESC}[38:2::10:200:30m`,
  'private mode': `${ESC}[?25l`,
  'cursor style': `${ESC}[2 q`,
  'character set': `${ESC}(B`,
  'save cursor': `${ESC}7`,
  'shift in': '\u000f',
  'one-byte introducer': '\u009b32m',
  link: `${ESC}]8;;https://example.com/a${ESC}\\`,
  title: `${ESC}]0;build\u0007`,
  'private message': `${ESC}^build${ESC}\\`,
  'long parameters': `${ESC}[0;1;4;38;2;100;200;30;48;2;100;200;30m`,
  'written as \\u001b': String.raw`\u001b[32m`,
  'written as \\u001B, twice encoded': String.raw`\\u001B[32m`,
  'written as \\x1b': String.raw`\x1b[1;32m`,
  'written as \\033': String.raw`\033[0m`,
  'written as \\e': String.raw`\e[0;32m`,
  'written as ^[': '^[[32m',
  'percent-encoded': '%1B%5B32m',
  'link written as \\u001b, then a color': String.raw`\u001b]8;;\u001b\\\u001b[0m`,
  'link, then a color written as \\033': `${ESC}]8;;${ESC}\\${OCTAL_RESET}`,
}
