import { describe, expect, test } from 'bun:test'

import { redactSecretsSync } from './scan'

// Fictional.
const VALUE = 'Zq7rT2mK9wX4pL8v'

describe('a quoted password holding an escaped quote', () => {
  test.each([
    String.raw`{"password":"ab\"${VALUE}"}`,
    String.raw`password="ab\"${VALUE}"`,
    String.raw`password='ab\'${VALUE}'`,
  ])('is masked whole: %s', (text) => {
    expect(redactSecretsSync(text)).not.toContain(VALUE)
  })
})

describe('a quoted value that ends in a backslash', () => {
  test.each([
    String.raw`password='abc123def\' api_key='${VALUE}'`,
    String.raw`password="abc123def\" api_key="${VALUE}"`,
  ])('leaves the next assignment masked: %s', (text) => {
    expect(redactSecretsSync(text)).not.toContain(VALUE)
  })
})
