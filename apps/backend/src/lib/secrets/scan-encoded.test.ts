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
