import { existsSync } from 'node:fs'

import { expect, test } from 'bun:test'

import { hiddenSkills } from './hidden-skills'

const SKILLS = new URL('../agent/builtin-skills/skills/', import.meta.url)

test('a provider skill is listed only once the conversation selects its provider', () => {
  const none = hiddenSkills([])

  expect(none).toContain('aws')
  expect(none).toContain('google-workspace')
  // Not tied to one credential: always listed.
  expect(none).not.toContain('github')
  expect(none).not.toContain('setup-aws-iam')

  const some = hiddenSkills([
    { provider: 'aws', id: 'role' },
    { provider: 'personal', id: 'gmail' },
  ])

  expect(some).not.toContain('aws')
  expect(some).not.toContain('aws-ec2-ssh')
  expect(some).not.toContain('google-workspace')
  expect(some).toContain('gcloud')
})

const CLUSTER_SKILLS = ['argocd', 'fluxcd', 'helm', 'k8s-monitoring', 'kubectl']

// A new team connects nothing, so its first greeting should not offer cluster or Git work (#7515).
test('engineering skills are listed only once a credential reaches what they operate', () => {
  const none = hiddenSkills([])

  for (const skill of [...CLUSTER_SKILLS, 'loki', 'monitoring-workflow', 'git-signing'])
    expect(none).toContain(skill)

  for (const provider of [
    'aws',
    'gcp',
    'tencent',
    'aliyun',
    'linode',
    'volcengine',
    'azure',
    'onprem',
  ]) {
    const cluster = hiddenSkills([{ provider, id: 'x' }])

    for (const skill of [...CLUSTER_SKILLS, 'loki', 'monitoring-workflow'])
      expect(cluster).not.toContain(skill)
    expect(cluster).toContain('git-signing')
  }

  const grafana = hiddenSkills([{ provider: 'grafana', id: 'g' }])

  expect(grafana).not.toContain('loki')
  expect(grafana).not.toContain('monitoring-workflow')
  for (const skill of CLUSTER_SKILLS) expect(grafana).toContain(skill)

  for (const provider of ['betterstack', 'uptime-kuma'])
    expect(hiddenSkills([{ provider, id: 'x' }])).not.toContain('monitoring-workflow')

  for (const github of [
    { provider: 'github', id: 'installation' },
    { provider: 'personal', id: 'github' },
    { provider: 'gitlab', id: 'binding' },
  ]) {
    const git = hiddenSkills([github])

    expect(git).not.toContain('git-signing')
    for (const skill of [...CLUSTER_SKILLS, 'loki']) expect(git).toContain(skill)
  }

  // Hetzner and Huawei reach no cluster through get_kubeconfig.
  expect(hiddenSkills([{ provider: 'hetzner', id: 'h' }])).toContain('kubectl')
})

// A renamed skill would otherwise stay listed for everyone without anyone noticing.
test('every hidden skill is a built-in skill', () => {
  for (const skill of hiddenSkills([]))
    expect(existsSync(new URL(`${skill}/SKILL.md`, SKILLS))).toBe(true)
})
