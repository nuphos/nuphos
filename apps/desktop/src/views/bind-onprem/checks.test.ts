import assert from 'node:assert/strict'
import test from 'node:test'

import { inspectKubeconfig, layeredChecks } from './checks.ts'

const states = (checks: ReturnType<typeof layeredChecks>) => checks.map((c) => c.state)

test('a certificate error fails TLS, not reachability, and skips the layers after it', () => {
  const checks = layeredChecks({
    reachable: false,
    unreachableReason:
      'Could not reach the API server through the relay: unable to get local issuer certificate',
  })

  assert.deepEqual(states(checks), ['ok', 'failed', 'skipped', 'skipped'])
  assert.match(checks[1].detail ?? '', /local issuer certificate/)
})

test('a 401 fails authentication and a relay outage fails reachability', () => {
  assert.deepEqual(
    states(
      layeredChecks({
        reachable: false,
        unreachableReason:
          'The API server rejected the credential (401). The token may have expired.',
      }),
    ),
    ['ok', 'ok', 'failed', 'skipped'],
  )
  assert.deepEqual(
    states(
      layeredChecks({
        reachable: false,
        unreachableReason: 'The relay agent in the cluster is not connected. Check the pods.',
      }),
    ),
    ['failed', 'skipped', 'skipped', 'skipped'],
  )
})

test('read-only or partly evaluated rights are a warning, never a failure', () => {
  const readOnly = layeredChecks({
    reachable: true,
    identity: { username: 'system:serviceaccount:nuphos-relay:nuphos', groups: [] },
    permissions: { namespace: 'default', summary: ['get, list, watch on pods'], canWrite: false },
  })
  const partial = layeredChecks({
    reachable: true,
    permissions: {
      namespace: 'default',
      summary: ['get on pods'],
      canWrite: null,
      incompleteReason: 'webhook',
    },
  })

  assert.deepEqual(states(readOnly), ['ok', 'ok', 'ok', 'warning'])
  assert.equal(readOnly[2].detail, 'system:serviceaccount:nuphos-relay:nuphos')
  assert.equal(partial[3].state, 'warning')
  assert.equal(partial[3].detail, 'webhook')
})

test('reads server, CA and auth method from a pasted kubeconfig', () => {
  const facts = inspectKubeconfig(`
apiVersion: v1
clusters:
  - name: dc1
    cluster:
      server: https://kubernetes.default.svc
      certificate-authority-data: LS0t
users:
  - name: nuphos
    user:
      token: abc
`)

  assert.deepEqual(facts, {
    server: 'https://kubernetes.default.svc',
    hasCa: true,
    auth: 'token',
    inClusterServer: true,
  })
  assert.equal(
    inspectKubeconfig(`clusters: [{cluster: {server: "https://10.0.0.1:6443"}}]
users: [{user: {exec: {command: aws}}}]`)?.auth,
    'exec',
  )
  assert.equal(inspectKubeconfig('not: [valid'), null)
})
