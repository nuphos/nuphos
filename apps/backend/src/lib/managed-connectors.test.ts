import { describe, expect, test } from 'bun:test'

import { selectedProviders } from '@/lib/agent/credential-asks'
import { partitionCredentials } from '@/lib/claude-code-preview/credential-listing'
import { managedConnectorStatus, meetingConnectorStatus } from '@/lib/managed-connector-types'
import { options as baseOptions } from '@/lib/test/credential-options-fixture'
import { allCredentialAccessFromOptions } from '@/routes/agent/credential-access'
import { renderAgentCredentialPrompt } from '@/routes/agent/credential-prompt'
import { normalizeCredentialAccess } from '@/routes/agent-sessions/credential-normalize'
import {
  assertConnectorSelectionAllowed,
  selectionScopedConnectorBinding,
} from '@/routes/teams/conversation-connector-scope'

import type { InputRequest } from '@/lib/agent/db/pending-decision'

const MONID_INCLUDED = {
  id: 'monid' as const,
  label: 'Monid',
  status: 'included' as const,
  includedUsd: 5,
  spentUsd: 0.42,
  heldUsd: 0,
  resetsAt: '2027-01-01T00:00:00.000Z',
}

const MONID_EXHAUSTED = {
  ...MONID_INCLUDED,
  status: 'exhausted' as const,
  spentUsd: 5,
}

const MONID_ASK: InputRequest = {
  id: 'req-1',
  question: 'Enable Monid?',
  category: 'integration',
  providers: ['monid'],
  status: 'open',
  askedAt: new Date('2026-12-15T00:00:00.000Z'),
}

describe('managedConnectorStatus', () => {
  const usage = {
    period: '2026-12',
    includedUsd: 5,
    spentUsd: 0.42,
    heldUsd: 0,
    resetsAt: '2027-01-01T00:00:00.000Z',
  }

  test('derives all four managed connector states', () => {
    expect(managedConnectorStatus(false, usage)).toBe('not_configured')
    expect(managedConnectorStatus(true, { ...usage, includedUsd: 0 })).toBe('not_included')
    expect(managedConnectorStatus(true, usage)).toBe('included')
    expect(managedConnectorStatus(true, { ...usage, spentUsd: 5 })).toBe('exhausted')
    expect(managedConnectorStatus(true, { ...usage, spentUsd: 4.5, heldUsd: 0.5 })).toBe(
      'exhausted',
    )
  })

  test('derives Google Meet managed connector states for uncapped and capped monthly usage', () => {
    const base = {
      period: '2026-12',
      usedMinutes: 42,
      resetsAt: '2027-01-01T00:00:00.000Z',
    }

    expect(meetingConnectorStatus(false, base)).toBe('not_configured')
    expect(meetingConnectorStatus(true)).toBe('not_configured')
    expect(meetingConnectorStatus(true, base)).toBe('included')
    expect(meetingConnectorStatus(true, { ...base, includedMinutes: 300 })).toBe('included')
    expect(meetingConnectorStatus(true, { ...base, includedMinutes: 42 })).toBe('exhausted')
  })
})

describe('managedConnectorIds conversation scope', () => {
  test('scopes /monid/* routes to managedConnectorIds with unset-means-all compatibility', () => {
    const usageScope = selectionScopedConnectorBinding('/monid/usage')
    const runScope = selectionScopedConnectorBinding('/monid/proxy/v1/run')

    expect(usageScope).toEqual({
      collection: 'monid',
      bindingId: 'monid',
      key: 'managedConnectorIds',
    })
    expect(runScope).toEqual({
      collection: 'monid',
      bindingId: 'monid',
      key: 'managedConnectorIds',
    })

    expect(() => assertConnectorSelectionAllowed({}, usageScope!)).not.toThrow()
    expect(() =>
      assertConnectorSelectionAllowed({ managedConnectorIds: ['monid'] }, runScope!),
    ).not.toThrow()
    expect(() => assertConnectorSelectionAllowed({ managedConnectorIds: [] }, runScope!)).toThrow(
      /not selected for the current conversation/u,
    )
  })

  test('normalizes managedConnectorIds preserving absent vs explicit list', () => {
    expect(normalizeCredentialAccess({}).managedConnectorIds).toBeUndefined()
    expect(
      normalizeCredentialAccess({ managedConnectorIds: ['monid', 'unknown'] }).managedConnectorIds,
    ).toEqual(['monid'])
    expect(normalizeCredentialAccess({ managedConnectorIds: [] }).managedConnectorIds).toEqual([])
  })
})

describe('managed connectors in list_credentials, prompt and integration asks', () => {
  test('lists managed connectors as selected when unset or ticked, and unselected when unticked', () => {
    const options = { ...baseOptions, managedConnectors: [MONID_INCLUDED] }
    const unset = partitionCredentials({}, options)

    expect(unset.selected).toContainEqual(
      expect.objectContaining({
        provider: 'monid',
        id: 'monid',
        label: 'Monid (Included · $0.42 / $5.00)',
      }),
    )

    const unchecked = partitionCredentials({ managedConnectorIds: [] }, options)

    expect(unchecked.selected.some((item) => item.provider === 'monid')).toBe(false)
    expect(unchecked.unselected).toContainEqual(
      expect.objectContaining({
        provider: 'monid',
        id: 'monid',
        selected: false,
      }),
    )

    const exhausted = partitionCredentials(
      { managedConnectorIds: ['monid'] },
      { ...baseOptions, managedConnectors: [MONID_EXHAUSTED] },
    )

    expect(exhausted.selected).toContainEqual(
      expect.objectContaining({
        provider: 'monid',
        label: 'Monid (Included · Limit reached)',
      }),
    )
  })

  test('renders managed connectors in credential prompt only when selected', () => {
    const options = { ...baseOptions, managedConnectors: [MONID_INCLUDED] }
    const baseAccess = allCredentialAccessFromOptions(options, 'user-1')
    const includedPrompt = renderAgentCredentialPrompt(
      { ...baseAccess, managedConnectorIds: ['monid'] },
      options,
      '507f1f77bcf86cd799439011',
    )

    expect(includedPrompt).toContain('Managed connectors')
    expect(includedPrompt).toContain('Monid (id=monid;')
    expect(includedPrompt).toContain('skills/monid/SKILL.md')

    const excludedPrompt = renderAgentCredentialPrompt(
      { ...baseAccess, managedConnectorIds: [] },
      options,
      '507f1f77bcf86cd799439011',
    )

    expect(excludedPrompt).not.toContain('Monid')
  })

  test('selecting monid answers an integration request asking for monid', () => {
    expect(selectedProviders(MONID_ASK, { managedConnectorIds: ['monid'] })).toEqual(['monid'])
    expect(selectedProviders(MONID_ASK, { managedConnectorIds: [] })).toEqual([])
  })
})
