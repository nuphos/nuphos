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

// The rules every OpenCode session gets, after the runtime's own.
const RULES = {
  bash: 'ask',
  shell: 'ask',
  edit: 'ask',
  webfetch: 'ask',
  'nuphos-tools_*': 'ask',
  'nuphos-credentials_*': 'ask',
  'nuphos-desktop_*': 'ask',
  'nuphos-tools_memory_get': 'allow',
  'nuphos-tools_channel_read': 'allow',
  'nuphos-tools_channel_post': 'allow',
  'nuphos-tools_channel_set_instructions': 'allow',
  'nuphos-tools_message_react': 'allow',
  'nuphos-tools_local_exec': 'allow',
  'nuphos-tools_local_terminal': 'allow',
  'nuphos-tools_local_upload': 'allow',
  'nuphos-tools_local_download': 'allow',
  'nuphos-tools_local_browser': 'allow',
  'nuphos-tools_vault_get': 'allow',
}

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
    ...RULES,
    skill: { aws: 'deny', jira: 'deny' },
  })
  // Nothing hidden denies no skill.
  assert.deepEqual(openCodePermission(''), {
    ...RULES,
  })
})

test("OpenCode keeps the runtime's own rules beside the denials", () => {
  assert.deepEqual(openCodePermission('aws', { read: 'ask', skill: 'ask' }), {
    read: 'ask',
    skill: { '*': 'ask', aws: 'deny' },
    ...RULES,
  })
  assert.deepEqual(openCodePermission('aws', 'allow'), {
    '*': 'allow',
    ...RULES,
    skill: { aws: 'deny' },
  })
  assert.deepEqual(openCodePermission('aws', { skill: { aws: 'allow', 'k*': 'allow' } }), {
    skill: { 'k*': 'allow', aws: 'deny' },
    ...RULES,
  })
})

// OpenCode's own decision for a call: its config flattened in order after the agent's default
// `*: allow`, the last matching rule winning (agent.ts defaults, permission/index.ts fromConfig
// and evaluate).
function decide(permission, name, tool = 'skill') {
  const match = (text, pattern) =>
    new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$').test(
      text,
    )
  const rules = Object.entries({
    '*': 'allow',
    ...(typeof permission === 'string' ? { '*': permission } : permission),
  }).flatMap(([key, value]) =>
    Object.entries(typeof value === 'string' ? { '*': value } : value).map(([pattern, action]) => ({
      key,
      pattern,
      action,
    })),
  )
  return rules.findLast((rule) => match(tool, rule.key) && match(name, rule.pattern)).action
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

test('OpenCode asks before Nuphos tool calls, except the ones that need no card here', () => {
  const configs = [
    undefined,
    'allow',
    { '*': 'allow' },
    { 'nuphos-tools_*': 'allow', 'nuphos-credentials_*': 'allow' },
    { 'nuphos-tools_create_box': 'allow', 'nuphos-tools_memory_get': 'ask', '*': 'allow' },
  ]
  for (const permission of configs)
    for (const hiddenSkills of ['', 'aws']) {
      const after = openCodePermission(hiddenSkills, permission)
      const label = (tool) => `${JSON.stringify(permission)}: ${tool}`
      // OpenCode asks about an MCP tool call under the tool's own name, for any input.
      for (const tool of [
        'nuphos-tools_create_box',
        'nuphos-tools_port_forward_start',
        'nuphos-tools_local_cua',
        'nuphos-credentials_get_credential',
      ])
        assert.equal(decide(after, '*', tool), 'ask', label(tool))
      // Claude Code runs these at once, and the backend asks before the computer and Vault ones.
      for (const tool of [
        'memory_get',
        'channel_read',
        'channel_post',
        'channel_set_instructions',
        'message_react',
        'local_exec',
        'local_terminal',
        'local_upload',
        'local_download',
        'local_browser',
        'vault_get',
      ])
        assert.equal(decide(after, '*', `nuphos-tools_${tool}`), 'allow', label(tool))
      assert.equal(
        decide(after, '*', 'github_create_issue'),
        decide(permission ?? {}, '*', 'github_create_issue'),
      )
    }
})
