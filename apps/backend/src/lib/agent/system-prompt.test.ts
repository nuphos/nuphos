import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'bun:test'

import { getSystemPrompt, renderPromptTemplate } from './system-prompt'

describe('renderPromptTemplate', () => {
  it('renders provided variables and empties unknown placeholders', () => {
    const out = renderPromptTemplate('test.md', 'Budget {{max_output_tokens}} tokens{{unknown}}.', {
      max_output_tokens: 32000,
    })

    expect(out).toBe('Budget 32000 tokens.')
  })

  it('is not fooled by the variable name appearing as prose', () => {
    // The regression this guards: the prompt text mentions the variable in
    // prose but the {{placeholder}} itself is gone, so the model never sees
    // its output budget. renderPromptTemplate logs an error in that case —
    // here we only assert the render itself leaves prose intact.
    const out = renderPromptTemplate(
      'test.md',
      'Respect max_output_tokens at all times.',
      { max_output_tokens: 32000 },
      ['max_output_tokens'],
    )

    expect(out).toBe('Respect max_output_tokens at all times.')
  })
})

describe('vendored prompt files', () => {
  it('system prompt renders with no placeholders left', async () => {
    const resolved = await getSystemPrompt('en')

    expect(resolved.source).toBe('repo')
    expect(resolved.prompt).not.toContain('{{')
    expect(resolved.prompt.length).toBeGreaterThan(1000)
  })

  // Every request re-sends this prompt. Guidance a skill already carries lives
  // only in that skill, and the output budget only in the turn rules.
  it('leaves skill-specific guidance to the skills', async () => {
    const { prompt } = await getSystemPrompt('en')

    for (const moved of [
      '# Deploy-from-name workflow',
      '# Nuphos S3 object links',
      '# Missing IAM permissions on the BYOC role itself',
      '# Monitoring & uptime',
      '# Response budget',
    ])
      expect(prompt).not.toContain(moved)
  })

  // The moved S3 and IAM rules apply only once the agent loads the aws skill, so its
  // description has to name those cases.
  it('the aws skill description names the cases moved into it', () => {
    const skill = readFileSync(
      new URL('./builtin-skills/skills/aws/SKILL.md', import.meta.url),
      'utf8',
    )
    const description = skill.match(/^description: (.*)$/m)?.[1] ?? ''

    expect(description).toContain('/s3-buckets/')
    expect(description).toContain('AccessDenied on the BYOC role')
  })

  // Every Bot loads this prompt, so it must not cast the agent as only a
  // coding/ops assistant: the Bot's own role comes first, and research work
  // gets its own rules.
  it('defers to the Bot identity and carries the research rules', async () => {
    const { prompt } = await getSystemPrompt('en')

    expect(prompt).toContain('its identity block (`<nuphos_bot_identity>`) sets your role')
    expect(prompt).toContain('# Research and reports')
    expect(prompt).toContain('Never make up numbers.')
    expect(prompt).toContain('Cite only pages you opened or that a search returned')
    expect(prompt).toContain('`render_artifact`')
    expect(prompt).not.toContain('Coding agents are single-player')
  })

  // A greeting in a new team should not be answered with code and cloud work
  // the team has not connected (#7515).
  it('asks for a task without listing engineering work', async () => {
    const { prompt } = await getSystemPrompt('en')

    expect(prompt).toContain('When the person has not given a task yet, briefly ask')
    expect(prompt).toContain('the tools connected in this conversation')
    expect(prompt).not.toContain('cloud or infrastructure accounts')
    expect(prompt).not.toContain('Build, fix, and review code')
  })

  it('renders the memory section in place, and leaves it out on request', async () => {
    const { prompt } = await getSystemPrompt('en')

    expect(prompt).toContain('# Memory\n\nYou have two memory tools')
    expect(prompt.indexOf('# Memory')).toBeLessThan(prompt.indexOf('# Past conversations'))
    expect((await getSystemPrompt('en', { memory: false })).prompt).not.toContain('memory_get')
  })

  it('keeps how to save an Instruction when the memory section is left out', async () => {
    const { prompt } = await getSystemPrompt('en', { memory: false })

    expect(prompt).toContain('save it as a personal Instruction with the `instructions` skill')
  })

  // A Bot told to save every rule as a personal Instruction loads it into all conversations (#9676).
  it('leaves where a Bot saves a rule to its identity block', async () => {
    const { prompt } = await getSystemPrompt('en', { memory: false })

    expect(prompt).toContain('when you have a `<nuphos_bot_identity>` block, it says where')
  })

  it('keeps base prompt positioning neutral and leaves cloud/K8s guidance to conditional injection', async () => {
    const { prompt } = await getSystemPrompt('en')

    expect(prompt).toContain('# Never self-limit')
    expect(prompt).not.toContain('# Nuphos ≠ Zeabur')
    expect(prompt).not.toContain('Kubernetes access has its own setup')
    expect(prompt).not.toContain('git, gh, aws, gcloud, kubectl, helm')
    expect(prompt).not.toContain("team's workspace")
  })

  // A Bot that does not know it can reach a teammate's Bot pretends it did (#7312).
  it('tells the agent it can reach a teammate or their Bot', async () => {
    const { prompt } = await getSystemPrompt('en')

    expect(prompt).toContain('`team_directory`')
    expect(prompt).toContain('`channel_create`')
    expect(prompt).toContain(
      'If you already share a chat with them, post there with `channel_post`',
    )
    expect(prompt).toContain('when your owner asks')
    expect(prompt).toContain('Never say a message was delivered unless a tool call sent it')
  })
})
