import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildManagedConnectorCredentialSections,
  buildMonidIntegrationCredentialSections,
} from '../components/agent/panel/credentialSectionsC.ts'
import { CATALOG } from '../views/addIntegrationCatalog.ts'

import {
  formatManagedResetDate,
  formatManagedUsd,
  managedCatalogProps,
  managedCatalogSummary,
  managedPickerSublabel,
  managedUsageBreakdown,
} from './managedConnectorFormat.ts'

const USAGE = {
  period: '2026-12',
  includedUsd: 5,
  spentUsd: 0.42,
  heldUsd: 0.58,
  resetsAt: '2027-01-01T00:00:00.000Z',
}

test('Monid is in Docs & knowledge and searchable by "monid"', () => {
  const docs = CATALOG.find((category) => category.id === 'document')
  const monid = docs?.items.find((item) => item.key === 'monid')

  assert.ok(monid)
  assert.equal(monid.name, 'Monid')
  assert.ok(monid.haystack.includes('monid'))
})

test('managedCatalogSummary covers all four managed connector states', () => {
  const included = managedCatalogSummary(
    { id: 'monid', name: 'Monid', status: 'included', usage: USAGE },
    'en-US',
  )

  assert.deepEqual(included, {
    text: 'No API key needed · $0.42 of $5.00 used',
    attention: false,
    pill: 'Included',
  })

  const exhausted = managedCatalogSummary(
    {
      id: 'monid',
      name: 'Monid',
      status: 'exhausted',
      usage: { ...USAGE, spentUsd: 5, heldUsd: 0 },
    },
    'en-US',
  )

  assert.deepEqual(exhausted, {
    text: 'Monthly limit reached · Resets Jan 1',
    attention: true,
    pill: 'Included',
  })

  assert.equal(
    managedCatalogSummary({
      id: 'monid',
      name: 'Monid',
      status: 'not_included',
      usage: { ...USAGE, includedUsd: 0 },
    }),
    null,
  )
  assert.equal(
    managedCatalogSummary({ id: 'monid', name: 'Monid', status: 'not_configured' }),
    null,
  )
})

test('managedUsageBreakdown computes spent, held, and remaining percentages cleanly', () => {
  const breakdown = managedUsageBreakdown(USAGE)

  assert.equal(formatManagedUsd(breakdown.remainingUsd, 'en-US'), '$4.00')
  assert.equal(Math.round(breakdown.spentPct * 10) / 10, 8.4)
  assert.equal(Math.round(breakdown.heldPct * 10) / 10, 11.6)
  assert.equal(formatManagedResetDate(USAGE.resetsAt, 'en-US'), 'Jan 1')
})

test('managed connector credential picker section formats included and exhausted states', () => {
  const sections = buildManagedConnectorCredentialSections([
    {
      id: 'monid',
      label: 'Monid',
      status: 'included',
      includedUsd: 5,
      spentUsd: 0.42,
      heldUsd: 0,
      resetsAt: USAGE.resetsAt,
    },
  ])

  assert.equal(sections.length, 1)
  assert.equal(sections[0].provider, 'monid')
  assert.equal(sections[0].items.length, 1)
  assert.equal(sections[0].items[0].id, 'monid')
  assert.equal(
    managedPickerSublabel({ status: 'included', spentUsd: 0.42, includedUsd: 5 }, 'en-US'),
    'Included · $0.42 / $5.00',
  )
  assert.equal(
    managedPickerSublabel({ status: 'exhausted', spentUsd: 5, includedUsd: 5 }, 'en-US'),
    'Included · Limit reached',
  )
})

test('managedCatalogProps surfaces own Vault Monid keys cleanly across managed states', () => {
  const noop = () => undefined
  const managedRow = { key: 'managed:monid', account: 'Monid' }
  const ownOne = [{ key: 'monid:1', account: 'Acme Monid' }]
  const ownTwo = [
    { key: 'monid:1', account: 'Acme Monid' },
    { key: 'monid:2', account: 'Research Monid' },
  ]

  const managedOnly = managedCatalogProps(
    [{ id: 'monid', name: 'Monid', status: 'included', usage: USAGE }],
    'monid',
    noop,
    [managedRow],
  )

  assert.equal(managedOnly?.badge, 'Included')
  assert.equal(managedOnly?.connectedSummary?.attention, false)
  assert.equal(managedOnly?.connectedSummary?.text, 'No API key needed · $0.42 of $5.00 used')

  const withIncluded = managedCatalogProps(
    [{ id: 'monid', name: 'Monid', status: 'included', usage: USAGE }],
    'monid',
    noop,
    [managedRow, ...ownOne],
  )

  assert.equal(withIncluded?.badge, 'Included')
  assert.equal(withIncluded?.connectedSummary?.attention, false)
  assert.equal(withIncluded?.connectedSummary?.text, 'Acme Monid · Vault · $0.42 / $5.00')

  const withExhausted = managedCatalogProps(
    [
      {
        id: 'monid',
        name: 'Monid',
        status: 'exhausted',
        usage: { ...USAGE, spentUsd: 5, heldUsd: 0 },
      },
    ],
    'monid',
    noop,
    [managedRow, ...ownOne],
  )

  assert.equal(withExhausted?.badge, 'Included')
  assert.equal(withExhausted?.connectedSummary?.attention, false)
  assert.equal(withExhausted?.connectedSummary?.text, 'Acme Monid · Vault')

  const withNotConfigured = managedCatalogProps([], 'monid', noop, ownTwo)

  assert.equal(withNotConfigured?.badge, undefined)
  assert.equal(withNotConfigured?.connectedSummary?.attention, false)
  assert.equal(withNotConfigured?.connectedSummary?.text, '2 Vault keys')
})

test('buildMonidIntegrationCredentialSections formats single and multiple Vault connections', () => {
  assert.deepEqual(buildMonidIntegrationCredentialSections([]), [])

  const single = buildMonidIntegrationCredentialSections([
    {
      integrationId: '507f1f77bcf86cd799439011',
      label: 'Acme Monid',
      vaultOwnerUserId: 'u1',
      vaultItemName: 'monid-acme',
    },
  ])

  assert.equal(single.length, 1)
  assert.equal(single[0].provider, 'monid')
  assert.equal(single[0].items[0].label, 'Acme Monid · Vault')

  const multi = buildMonidIntegrationCredentialSections([
    {
      integrationId: '507f1f77bcf86cd799439011',
      label: 'Acme Monid',
      vaultOwnerUserId: 'u1',
      vaultItemName: 'monid-acme',
    },
    {
      integrationId: '507f1f77bcf86cd799439012',
      label: 'Lab Monid',
      vaultOwnerUserId: 'u1',
      vaultItemName: 'monid-lab',
    },
  ])

  assert.equal(multi[0].items.length, 2)
  assert.equal(multi[0].items[0].label, 'Acme Monid')
  assert.equal(multi[0].items[0].sublabel, 'Vault · monid-acme')
})
