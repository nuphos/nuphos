import { describe, expect, test } from 'bun:test'

import { appendUptimeKumaInstanceLines } from './credential-prompt-sections'
import {
  appendGrafanaInstanceLines,
  appendSonarqubeIntegrationLines,
  appendVercelIntegrationLines,
} from './credential-prompt-sections-devtools'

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

describe('Grafana and SonarQube lines', () => {
  test('list their URL without the user info, query or fragment a token may sit in', () => {
    const saved = 'https://user:pass@metrics.example.com/base?token=t#k'
    const lines: string[] = []

    appendGrafanaInstanceLines(
      lines,
      [{ instanceId: '0123456789abcdef01234567', name: 'Grafana', grafanaUrl: saved }],
      'team-1',
    )
    appendSonarqubeIntegrationLines(lines, [
      { integrationId: '0123456789abcdef01234568', label: 'SonarQube', baseUrl: saved },
    ])

    const text = lines.join('\n')

    expect(text).toContain('grafanaUrl=https://metrics.example.com/base;')
    expect(text).toMatch(/baseUrl=https:\/\/metrics\.example\.com\/base$/m)
    expect(text).not.toMatch(/pass@|token=t|#k/)
  })
})

describe('appendVercelIntegrationLines', () => {
  test('describes read and write Vercel capabilities without stale read-only copy', () => {
    const lines: string[] = []

    appendVercelIntegrationLines(
      lines,
      [{ integrationId: '0123456789abcdef01234569', label: 'Team Vercel', handle: 'acme' }],
      'team-1',
    )

    const text = lines.join('\n')

    expect(text).toContain('Vercel integrations (read and write, via Composio):')
    expect(text).toContain('skills/vercel/scripts/composio.sh team-1 0123456789abcdef01234569 TOOL')
    expect(text).not.toContain('read-only')
    expect(text).not.toContain('rendered images')
  })
})
