import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { test } from 'node:test'

import { agentEnv } from '../image/acp-shim.mjs'
import { nuphosCodexSessionConfig } from '../image/codex-acp/session-config.mjs'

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

// The permission the OpenCode agent starts with, under the runtime's own config content.
function openCodePermission(hiddenSkills, permission) {
  const env = agentEnv(
    'opencode',
    { env: { NUPHOS_HIDDEN_SKILLS: hiddenSkills } },
    {
      ...runtimeEnv,
      ...(permission === undefined
        ? {}
        : { OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission }) }),
    },
  )
  assert.equal(env.NUPHOS_HIDDEN_SKILLS, undefined)
  return JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? '{}').permission
}

test("the OpenCode agent starts with the session's hidden skills denied", () => {
  assert.deepEqual(openCodePermission('aws,jira'), {
    bash: 'ask',
    shell: 'ask',
    edit: 'ask',
    webfetch: 'ask',
    skill: { aws: 'deny', jira: 'deny' },
  })
  // Nothing hidden denies no skill.
  assert.deepEqual(openCodePermission(''), {
    bash: 'ask',
    shell: 'ask',
    edit: 'ask',
    webfetch: 'ask',
  })
})

test("OpenCode keeps the runtime's own rules beside the denials", () => {
  assert.deepEqual(openCodePermission('aws', { read: 'ask', skill: 'ask' }), {
    read: 'ask',
    skill: { '*': 'ask', aws: 'deny' },
    bash: 'ask',
    shell: 'ask',
    edit: 'ask',
    webfetch: 'ask',
  })
  assert.deepEqual(openCodePermission('aws', 'allow'), {
    '*': 'allow',
    bash: 'ask',
    shell: 'ask',
    edit: 'ask',
    webfetch: 'ask',
    skill: { aws: 'deny' },
  })
  assert.deepEqual(openCodePermission('aws', { skill: { aws: 'allow', 'k*': 'allow' } }), {
    skill: { 'k*': 'allow', aws: 'deny' },
    bash: 'ask',
    shell: 'ask',
    edit: 'ask',
    webfetch: 'ask',
  })
})

// OpenCode's own decision for a call: its config flattened in order, the last matching rule
// winning (permission/index.ts fromConfig and evaluate), `ask` when none matches.
function decide(permission, name, tool = 'skill') {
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
    rules.findLast((rule) => match(tool, rule.key) && match(name, rule.pattern))?.action ?? 'ask'
  )
}

test('OpenCode decides every other skill as before and the hidden ones as denied', () => {
  const configs = [
    { '*': 'deny', skill: 'allow' },
    { '*': 'ask', skill: { 'k*': 'allow', jira: 'deny' } },
    { skill: { 'a*': 'allow', aws: 'allow' } },
    'allow',
    {},
  ]
  for (const permission of configs) {
    const after = openCodePermission('aws,kubectl', permission)
    for (const name of ['aws', 'aliyun', 'jira', 'kubectl', 'github'])
      assert.equal(
        decide(after, name),
        ['aws', 'kubectl'].includes(name) ? 'deny' : decide(permission, name),
        `${JSON.stringify(permission)}: ${name}`,
      )
  }
})

test('OpenCode asks before the shell, edits and web fetches, whatever else it is told', () => {
  const configs = [
    undefined,
    'allow',
    { '*': 'allow' },
    { bash: 'allow', '*': 'allow', edit: { '*.md': 'allow' } },
    { shell: { 'git *': 'allow' }, webfetch: 'allow' },
  ]
  for (const permission of configs)
    for (const hiddenSkills of ['', 'aws']) {
      const after = openCodePermission(hiddenSkills, permission)
      for (const [tool, input] of [
        ['bash', 'ls'],
        ['shell', 'git push'],
        ['edit', 'README.md'],
        ['webfetch', 'https://example.com/'],
      ])
        assert.equal(decide(after, input, tool), 'ask', `${JSON.stringify(permission)}: ${tool}`)
      assert.equal(
        decide(after, 'notes.txt', 'read'),
        decide(permission ?? {}, 'notes.txt', 'read'),
      )
    }
})
