import { describe, expect, test } from 'bun:test'

import { ASSISTANT_GREETING, buildSuggestedPrompts, deriveThreadTitle } from './status'

describe('Slack assistant greeting and suggested prompts', () => {
  test('uses team-wide positioning in the greeting and default chips', () => {
    const prompts = buildSuggestedPrompts()
    const combined = [ASSISTANT_GREETING, ...prompts.map((p) => `${p.title}: ${p.message}`)].join(
      '\n',
    )

    expect(prompts).toHaveLength(4)
    expect(combined).not.toContain('review code')
    expect(combined).not.toContain('debug a service')
    expect(combined).not.toContain('dig into an alert')
    expect(combined).not.toContain('Review a PR')
    expect(combined).not.toContain('Recent alerts')
  })

  test('leads with a channel summary chip when a context channel is present', () => {
    const prompts = buildSuggestedPrompts('C123')

    expect(prompts).toHaveLength(4)
    expect(prompts[0]?.title).toBe('Summarize this channel')
    expect(prompts[0]?.message).toContain('<#C123>')
  })
})

test('a thread title is filtered before it is cut', async () => {
  const key = `AKIA${'A1B2'.repeat(4)}`
  const title = await deriveThreadTitle(`Please check the nightly deploy job that uses ${key}`)

  expect(title).toStartWith('Please check the nightly deploy job')
  expect(title).not.toContain('AKIA')
})
