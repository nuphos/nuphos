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
