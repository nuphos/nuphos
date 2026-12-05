import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { test } from 'node:test'

import { agentEnv } from '../image/acp-shim.mjs'
import { nuphosCodexSessionConfig } from '../image/codex-acp/session-config.mjs'
import { openCodeHiddenSkills } from '../image/opencode-session.mjs'

const runtimeEnv = { PATH: '/usr/bin:/bin', HOME: tmpdir() }
const hidden = { NUPHOS_HIDDEN_SKILLS: 'aws,jira' }

test('Codex turns off the provider skills the conversation has no credential for', () => {
  const kept = { name: 'mine', enabled: false }
  const { skills } = nuphosCodexSessionConfig(
    { skills: { config: [kept] } },
    { 'ai.nuphos/codex': { env: { ...hidden } } },
    runtimeEnv,
  )

  assert.deepEqual(skills, {
    max_context_tokens: 10_000,
    config: [kept, { name: 'aws', enabled: false }, { name: 'jira', enabled: false }],
  })
  // Nothing hidden leaves the catalog settings as they were.
  assert.deepEqual(
    nuphosCodexSessionConfig({}, { 'ai.nuphos/codex': { env: {} } }, runtimeEnv).skills,
    { max_context_tokens: 10_000 },
  )
})

test('OpenCode denies the hidden skills and keeps its own skill rules', () => {
  const config = (env, skills) =>
    JSON.parse(
      openCodeHiddenSkills(env, skills).OPENCODE_CONFIG_CONTENT ??
        env.OPENCODE_CONFIG_CONTENT ??
        '{}',
    )

  assert.deepEqual(config({}, 'aws,jira').permission, { skill: { aws: 'deny', jira: 'deny' } })
  assert.deepEqual(
    config(
      { OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: { bash: 'ask', skill: 'ask' } }) },
      'aws',
    ).permission,
    { bash: 'ask', skill: { '*': 'ask', aws: 'deny' } },
  )
  assert.deepEqual(
    config({ OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: 'allow' }) }, 'aws').permission,
    { '*': 'allow', skill: { '*': 'allow', aws: 'deny' } },
  )
  assert.equal(config({}, '').permission, undefined)
})

// OpenCode's own decision for a skill: its config flattened in order, the last matching rule
// winning (permission/index.ts fromConfig and evaluate), `ask` when none matches.
function decide(permission, name) {
  const match = (text, pattern) =>
    new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$').test(
      text,
    )
  const rules = Object.entries(
    typeof permission === 'string' ? { '*': permission } : permission,
  ).flatMap(([key, value]) =>
    Object.entries(typeof value === 'string' ? { '*': value } : value).map(([pattern, action]) => ({
      key,
      pattern,
      action,
    })),
  )
  return (
    rules.findLast((rule) => match('skill', rule.key) && match(name, rule.pattern))?.action ?? 'ask'
  )
}

test('OpenCode decides every other skill as before and the hidden ones as denied', () => {
  const configs = [
    { skill: 'allow', '*': 'deny' },
    { skill: { aws: 'allow', '*': 'allow' }, '*': 'allow' },
    { '*': 'ask', skill: { 'k*': 'allow', jira: 'deny' } },
    { skill: { 'a*': 'allow' }, 's*': { '*': 'ask' } },
    'allow',
    {},
  ]
  const names = ['aws', 'aliyun', 'jira', 'kubectl', 'github']
  for (const permission of configs) {
    const after = JSON.parse(
      openCodeHiddenSkills(
        { OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission }) },
        'aws,kubectl',
      ).OPENCODE_CONFIG_CONTENT ?? JSON.stringify({ permission }),
    ).permission
    for (const name of names)
      assert.equal(
        decide(after, name),
        ['aws', 'kubectl'].includes(name) ? 'deny' : decide(permission, name),
        `${JSON.stringify(permission)}: ${name}`,
      )
  }
})

test('OpenCode keeps a policy whose order a numeric skill name would change', () => {
  const permission = { skill: 'allow', 's*': { 365: 'deny' } }
  const after = JSON.parse(
    openCodeHiddenSkills({ OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission }) }, 'aws')
      .OPENCODE_CONFIG_CONTENT ?? JSON.stringify({ permission }),
  ).permission

  assert.deepEqual(after, permission)
  assert.equal(decide(after, '365'), 'deny')
})

test("the OpenCode agent starts with the session's hidden skills denied", () => {
  const env = agentEnv('opencode', { env: { ...hidden } }, runtimeEnv)

  assert.deepEqual(JSON.parse(env.OPENCODE_CONFIG_CONTENT).permission, {
    skill: { aws: 'deny', jira: 'deny' },
  })
  // The list itself stays out of the agent's environment.
  assert.equal(env.NUPHOS_HIDDEN_SKILLS, undefined)
})
