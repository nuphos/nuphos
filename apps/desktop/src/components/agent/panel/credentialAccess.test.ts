import assert from 'node:assert/strict'
import { test } from 'node:test'

import { credentialSelectionSignature, normalizeCredentialAccess } from './credentialAccess.ts'

import type { AgentCredentialSelection } from '../../../api'

// A selection saved while a since-removed provider existed still carries its ids.
test('a stored selection with a removed provider key loads and saves', () => {
  const stored = { awsRoleIds: ['aws-1'], zeaburIds: ['z-1'] } as Partial<AgentCredentialSelection>
  const selection = normalizeCredentialAccess(stored)

  assert.deepEqual(selection.awsRoleIds, ['aws-1'])
  assert.equal('zeaburIds' in selection, false)
  assert.equal(
    credentialSelectionSignature(selection),
    credentialSelectionSignature(normalizeCredentialAccess({ awsRoleIds: ['aws-1'] })),
  )
})
