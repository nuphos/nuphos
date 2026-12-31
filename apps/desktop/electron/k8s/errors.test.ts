import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { isNetworkError } from '../../src/api/errors.ts'

import { K8sUnauthorizedError, translateK8sError } from './errors.ts'

describe('translateK8sError', () => {
  it('replaces raw Kubernetes 401 details with an actionable message', () => {
    const translated = translateK8sError(
      new Error('HTTP-Code: 401 Message: Unauthorized Headers: {"audit-id":"should-not-be-shown"}'),
    )

    assert.ok(translated instanceof K8sUnauthorizedError)
    assert.match(translated.message, /Reconnect this cluster/)
    assert.doesNotMatch(translated.message, /audit-id/)
  })

  it('leaves unrelated failures unchanged', () => {
    const original = new Error('connection refused')

    assert.equal(translateK8sError(original), original)
  })

  it('explains a request the API server never answered', () => {
    for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'UND_ERR_CONNECT_TIMEOUT']) {
      const original = new TypeError('fetch failed', {
        cause: Object.assign(new Error(code), { code }),
      })
      const translated = translateK8sError(original) as Error

      assert.equal(translated.name, 'Error')
      assert.match(translated.message, /^Can't reach this cluster's API server\./)
      assert.equal(translated.cause, original)
      // Retry and toast logic still has to read it as a network failure.
      assert.equal(isNetworkError(translated), true)
    }
  })

  it('keeps a failure that may have followed a sent request', () => {
    // A change may already be applied, so the screen must not ask to try again.
    for (const code of ['ECONNRESET', 'UND_ERR_SOCKET', 'ETIMEDOUT']) {
      const original = new TypeError('fetch failed', {
        cause: Object.assign(new Error(code), { code }),
      })

      assert.equal(translateK8sError(original), original)
    }
  })

  it('keeps a message that already names its failure', () => {
    // The cluster access gate reads the code out of the message.
    const original = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6443'), {
      code: 'ECONNREFUSED',
    })

    assert.equal(translateK8sError(original), original)
  })

  it('keeps a certificate failure as it was', () => {
    const original = new TypeError('fetch failed', {
      cause: Object.assign(new Error('self-signed certificate'), {
        code: 'DEPTH_ZERO_SELF_SIGNED_CERT',
      }),
    })

    assert.equal(translateK8sError(original), original)
  })
})
