import { describe, expect, test } from 'bun:test'

import { HIDDEN } from './hidden-chars.fixture'
import { findEmbeddedSecret, redactSecrets, redactSecretsSync } from './scan'

describe('invisible format characters next to a token', () => {
  test('a hidden character right next to a token keeps the token matched', async () => {
    const aws = 'AKIAIOSFODNN7EXAMPLQ'

    for (const [charName, char] of Object.entries(HIDDEN)) {
      for (const text of [`x${char}${aws} y`, `id ${aws}${char}z`, `x${char}${aws}${char}z`]) {
        const plain = text.replaceAll(char, ' ')
        const result = await redactSecrets(text)

        expect({ charName, redacted: result.redacted.includes(aws) }).toEqual({
          charName,
          redacted: false,
        })
        expect(result.redactedCount).toBe((await redactSecrets(plain)).redactedCount)
        expect(redactSecretsSync(text).includes(aws)).toBe(false)
        expect(await findEmbeddedSecret(text)).not.toBeNull()
      }
    }
  })

  test('a split token next to a hidden character is still redacted once', async () => {
    const dummy = 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
    const text = `x\u200B${dummy.slice(0, 6)}\u200B${dummy.slice(6)}\u200Bz`
    const result = await redactSecrets(text)

    expect(result.redacted.includes(dummy.slice(0, 6))).toBe(false)
    expect(result.redactedCount).toBe(1)
    expect(redactSecretsSync(text).includes(dummy.slice(6))).toBe(false)
  })
})
