import { describe, expect, test } from 'bun:test'

import { buildSlackMessage } from './chat-channel-messages'

describe('buildSlackMessage', () => {
  test('uses neutral teammate tone and route-catalog link guidance for Slack-originated turns', () => {
    const prompt = buildSlackMessage({ nuphosOriginated: false }, 'team-1') ?? ''

    expect(prompt).toContain('Write like a helpful teammate in Slack:')
    expect(prompt).toContain('skills/nuphos-api/references/gui-routes.md')
    expect(prompt).not.toContain('human engineer')
    expect(prompt).not.toContain('let me run kubectl')
    expect(prompt).not.toContain('now checking the logs')
    expect(prompt).not.toContain('EKS cluster')
    expect(prompt).not.toContain('GKE cluster')
  })

  test('uses neutral narration examples and route-catalog link guidance for mirrored turns', () => {
    const prompt = buildSlackMessage({ nuphosOriginated: true }, 'team-1') ?? ''

    expect(prompt).toContain('skills/nuphos-api/references/gui-routes.md')
    expect(prompt).not.toContain('let me run kubectl')
    expect(prompt).not.toContain('now checking the logs')
    expect(prompt).not.toContain('ECS cluster')
  })
})
