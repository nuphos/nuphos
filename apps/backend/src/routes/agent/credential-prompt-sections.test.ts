import { describe, expect, test } from 'bun:test'

import { appendUptimeKumaInstanceLines } from './credential-prompt-sections'
import {
  appendGrafanaInstanceLines,
  appendSonarqubeIntegrationLines,
  appendSupabaseIntegrationLines,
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
    appendSonarqubeIntegrationLines(
      lines,
      [{ integrationId: '0123456789abcdef01234568', label: 'SonarQube', baseUrl: saved }],
      'team-1',
    )

    const text = lines.join('\n')

    expect(text).toContain('grafanaUrl=https://metrics.example.com/base;')
    expect(text).toContain(
      'baseUrl=https://metrics.example.com/base; proxyBase="/teams/team-1/sonarqube-integrations/0123456789abcdef01234568/proxy"',
    )
    expect(text).not.toMatch(/pass@|token=t|#k/)
  })
})

describe('appendSupabaseIntegrationLines', () => {
  test('surfaces per-binding write access and avoids stale copy', () => {
    const lines: string[] = []

    appendSupabaseIntegrationLines(
      lines,
      [
        {
          integrationId: '0123456789abcdef01234567',
          label: 'Legacy Org',
          handle: 'legacy-org',
          writeEnabled: false,
        },
        {
          integrationId: '0123456789abcdef01234568',
          label: 'Active Org',
          handle: 'active-org',
          writeEnabled: true,
        },
      ],
      'team-1',
    )

    const text = lines.join('\n')

    expect(text).toContain('access=read-only (reconnect for writes)')
    expect(text).toContain('access=read and write')
    expect(text).not.toContain('rendered images')
  })
})
