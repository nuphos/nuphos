import { describe, expect, test } from 'bun:test'

import { appendUptimeKumaInstanceLines } from './credential-prompt-sections'

describe('appendUptimeKumaInstanceLines', () => {
  test('lists baseUrl without the user info, query or fragment a token may sit in', () => {
    const lines: string[] = []

    appendUptimeKumaInstanceLines(
      lines,
      [
        {
          instanceId: '0123456789abcdef01234567',
          label: 'Kuma',
          baseUrl: 'https://user:pass@kuma.example.com/status?token=t#k',
          authType: 'password',
        },
      ],
      'team-1',
    )

    const text = lines.join('\n')

    expect(text).toContain('baseUrl=https://kuma.example.com/status;')
    expect(text).not.toMatch(/pass@|token=t|#k/)
  })
})
