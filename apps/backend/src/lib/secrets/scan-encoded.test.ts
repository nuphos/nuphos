import { describe, expect, test } from 'bun:test'

import { redactSecrets, redactSecretsSync } from './scan'

// Fictional values.
const KEY = 'Zq7rT2mK9wX4pL8vB3nD'
const LOGIN = 'hunter2Passw0rd'

const SCANS = {
  redactSecretsSync,
  redactSecrets: async (text: string) => (await redactSecrets(text)).redacted,
}

const encoded = (text: string, times: number): string =>
  times === 0 ? text : encoded(JSON.stringify(text), times - 1)

describe.each(Object.entries(SCANS))('%s', (_name, scan) => {
  test.each([
    ['Bearer', 'bearer-token'],
    ['Basic', 'basic-auth'],
    ['token', 'secret-phrase'],
    ['api key', 'secret-phrase'],
  ])('reads "%s" after a line break or tab written as an escape', async (word, kind) => {
    for (const before of ['\n', '\r\n', '\t'])
      for (const times of [1, 2]) {
        const line = (value: string) => encoded(`sent${before}${word} ${value}${before}done`, times)

        expect(await scan(line(KEY))).toBe(line(`[REDACTED:${kind}]`))
      }
  })

  test.each([1, 2, 3, 4])('reads a password field in JSON encoded %d times over', async (times) => {
    const body = (value: string) => encoded(JSON.stringify({ password: value, user: 'a' }), times)

    expect(await scan(body(LOGIN))).toBe(body('[REDACTED:secret-assignment]'))
    expect(await scan(body('correct horse battery'))).toBe(body('[REDACTED:secret-assignment]'))
  })

  test('leaves what is not a secret as it was', async () => {
    for (const times of [1, 2, 4]) {
      const body = encoded(
        JSON.stringify({
          password: '',
          secret: 'x',
          author: 'Ada Lovelace',
          token: '[REDACTED:a]',
        }),
        times,
      )

      expect(await scan(body)).toBe(body)

      const unquoted = encoded(JSON.stringify({ password: null, name: 'Something' }), times)

      expect(await scan(unquoted)).toBe(unquoted)
    }
  })
})

test('reads an encoded value that was cut off before its closing quote', () => {
  expect(redactSecretsSync(String.raw`{\"password\":\"hunter2Passw0rd`)).toBe(
    String.raw`{\"password\":\"[REDACTED:secret-assignment]`,
  )
})

test('a long encoded value is replaced whole, in linear time', () => {
  const long = 'ab '.repeat(200_000)
  const start = performance.now()

  expect(redactSecretsSync(encoded(JSON.stringify({ password: long }), 1))).toBe(
    encoded(JSON.stringify({ password: '[REDACTED:secret-assignment]' }), 1),
  )
  // Every line break in it is one more escape to read past.
  const lines = 'ab\n'.repeat(200_000)

  expect(redactSecretsSync(encoded(JSON.stringify({ password: lines }), 1))).toBe(
    encoded(JSON.stringify({ password: '[REDACTED:secret-assignment]' }), 1),
  )
  for (const piece of [String.raw`password\":\"`, String.raw`password\\\\`, String.raw`\nBearer `])
    redactSecretsSync(piece.repeat(50_000))
  expect(performance.now() - start).toBeLessThan(3_000)
})

/** A log line whose URL carries another, percent-encoded `times` over, with KEY in its query. */
const carried = (name: string, times: number): string => {
  let url = `https://b.example.test/hook?${name}=${KEY}`

  for (let i = 0; i < times; i++) url = encodeURIComponent(url)

  return `request to https://a.example.test/go?next=${url} failed`
}

describe.each(Object.entries(SCANS))('%s, a URL carried inside another', (_name, scan) => {
  test.each([1, 2, 3])('masks its secret query value, encoded %d times over', async (times) => {
    for (const name of ['token', 'client_secret', 'api_key', 'X-Amz-Credential']) {
      expect(await scan(carried(name, times))).not.toContain(KEY)
      expect(await scan(carried(name, times).replace(/%3D/g, '%3d'))).not.toContain(KEY)
    }
  })

  test('keeps a carried URL with nothing secret in it', async () => {
    const text = `to https://a.example.test/go?next=${encodeURIComponent('https://b.example.test/x?page=123456789&q=token')} now`

    expect(await scan(text)).toBe(text)
  })
})

/** A log line whose URL carries another with a login, percent-encoded `times` over. */
const carriedLogin = (password: string, times: number): string => {
  let url = `redis://default:${encodeURIComponent(password)}@cache.example.test:6379/0`

  for (let i = 0; i < times; i++) url = encodeURIComponent(url)

  return `request to https://a.example.test/go?next=${url}&page=2 failed`
}

describe.each(Object.entries(SCANS))('%s, a percent-encoded URL with a login', (_name, scan) => {
  test.each([1, 2, 3])('masks only the password, encoded %d times over', async (times) => {
    for (const password of [LOGIN, 'hunter2@pass:w/rd']) {
      const line = carriedLogin(password, times)
      let shown = password

      for (let i = 0; i <= times; i++) shown = encodeURIComponent(shown)
      const masked = line.replace(shown, '[REDACTED:url-credentials]')

      expect(await scan(line)).toBe(masked)
      expect(await scan(masked)).toBe(masked)
      expect(await scan(line.replace(/%[0-9A-F]{2}/g, (hex) => hex.toLowerCase()))).not.toContain(
        'hunter2',
      )
    }
  })

  test('keeps a URL with no password', async () => {
    for (const url of ['https://example.test:8443/a@b', 'https://ada@example.test/x:y']) {
      const text = `to ${encodeURIComponent(url)} now`

      expect(await scan(text)).toBe(text)
    }
  })
})

describe.each(Object.entries(SCANS))('%s, signature and ticket values', (_name, scan) => {
  test.each(['sig', 'signature', 'X-Amz-Signature', 'ticket', 'ws_ticket'])(
    'masks the value of %s',
    async (name) => {
      expect(await scan(`GET https://a.example.test/f?page=2&${name}=${KEY}`)).not.toContain(KEY)
      for (const times of [1, 2]) expect(await scan(carried(name, times))).not.toContain(KEY)
      expect(await scan(carried(`page=2&${name}`, 1))).not.toContain(KEY)
    },
  )

  test('keeps names that only look alike', async () => {
    const text = [
      'design=rounded-corners',
      'assign: ada-lovelace',
      'code=ERR_MODULE_NOT_FOUND',
      'key=users/123456/avatar',
      'ticketId: 12345678',
      'signatureAlgorithm: SHA256withRSA',
    ].join(' ')

    expect(await scan(text)).toBe(text)
  })
})

describe.each(Object.entries(SCANS))('%s, names and values written as escapes', (_name, scan) => {
  test.each([
    `token%3A${KEY}`,
    `%22token%22%3A%22${KEY}%22`,
    `authorization%3DBearer%20${KEY}`,
    `token%20%3D%20${KEY}`,
    `auth%5Btoken%5D%3D${KEY}`,
    `auth[token]=${KEY}`,
    `q=x%20sk-${KEY}`,
  ])('masks %s', async (carriedText) => {
    const masked = await scan(`GET /go?next=${carriedText} failed`)

    expect(masked).not.toContain(KEY)
    expect(masked).toEndWith(' failed')
    expect(await scan(masked)).toBe(masked)
  })

  test.each([4, 5, 8, 40])('reads an assignment encoded %d times over', async (times) => {
    for (let text = `token=${KEY}&page=2`, i = 0; i < times; i++) {
      text = encodeURIComponent(text)
      if (i === times - 1) expect(await scan(`to ${text} now`)).not.toContain(KEY)
    }
  })

  test('keeps encoded text with nothing secret in it', async () => {
    const path = encodeURIComponent('/teams/69e989027ab63e8d6a0ffcb6/agent/e83a6fec?page=2&q=a b')
    const text = `to /go?next=${path}&author=Ada%20Lovelace 100%25 done`

    expect(await scan(text)).toBe(text)
  })
})

describe.each(Object.entries(SCANS))('%s, a value with a letter outside ASCII', (_name, scan) => {
  test.each([1, 2, 3])('masks all of it, encoded %d times over', async (times) => {
    for (const letter of ['\u00e0', '\u0420']) {
      const value = `hunter${letter}2Passw0rd`

      for (let text of [`redis://u:${value}@h/0`, `password:${value}`]) {
        for (let i = 0; i < times; i++) text = encodeURIComponent(text)
        const masked = await scan(`to ${text} now`)

        expect(masked).not.toContain('Passw0rd')
        expect(masked).toEndWith(' now')
      }
    }
  })
})
