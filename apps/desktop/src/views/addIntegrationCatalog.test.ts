import assert from 'node:assert/strict'
import test from 'node:test'

import { buildGcpCredentialSections } from '../components/agent/panel/credentialSections.ts'

import { CATALOG, isAddIntegrationKey } from './addIntegrationCatalog.ts'

test('Firebase discovery reuses the Google Cloud connection entry and selection', () => {
  const matches = CATALOG.flatMap((category) => category.items).filter((item) =>
    item.haystack.includes('firebase'),
  )

  assert.equal(matches.length, 1)
  assert.equal(matches[0].key, 'gcp')
  assert.match(matches[0].name, /Firebase/)
  assert.match(matches[0].description, /Firebase projects, Hosting/)
})

test('Firebase credential discovery keeps the existing GCP binding identifiers', () => {
  const [section] = buildGcpCredentialSections([
    {
      serviceAccountId: 'binding',
      projectId: 'example-project',
      serviceAccountEmail: 'connector@example.test',
    },
  ])

  assert.equal(section.title, 'Google Cloud / Firebase')
  assert.equal(section.provider, 'gcp')
  assert.equal(section.items[0].id, 'binding')
})

test('Figma appears in the Design catalog only', () => {
  const groups = CATALOG.filter((category) => category.items.some((item) => item.key === 'figma'))

  assert.deepEqual(
    groups.map((category) => category.id),
    ['design'],
  )
  assert.equal(groups[0].title, 'Design')
})

test('Supabase appears in the Databases catalog only', () => {
  const groups = CATALOG.filter((category) =>
    category.items.some((item) => item.key === 'supabase'),
  )

  assert.deepEqual(
    groups.map((category) => category.id),
    ['databases'],
  )
  assert.equal(groups[0].title, 'Databases')

  const supabase = groups[0].items.find((item) => item.key === 'supabase')

  assert.ok(supabase)
  assert.doesNotMatch(supabase.description, /read-only/i)
})

test('Vercel appears in the Cloud catalog only', () => {
  const groups = CATALOG.filter((category) => category.items.some((item) => item.key === 'vercel'))

  assert.deepEqual(
    groups.map((category) => category.id),
    ['infrastructure'],
  )
  assert.equal(groups[0].title, 'Cloud')
})

test('Canva appears in the Design catalog only', () => {
  const groups = CATALOG.filter((category) => category.items.some((item) => item.key === 'canva'))

  assert.deepEqual(
    groups.map((category) => category.id),
    ['design'],
  )
  assert.equal(groups[0].title, 'Design')
})

test('a custom MCP server is added from the Custom catalog and found by search', () => {
  const groups = CATALOG.filter((category) => category.items.some((item) => item.key === 'mcp'))

  assert.deepEqual(
    groups.map((category) => category.id),
    ['custom'],
  )
  assert.equal(groups[0].items[0].name, 'Custom MCP server')
  assert.match(groups[0].items[0].haystack, /model context protocol/)
})

test('stale install callbacks can only reopen known provider keys, never their labels', () => {
  for (const key of [
    'github',
    'gitlab',
    'cloudflare',
    'linear',
    'jira',
    'asana',
    'trello',
    'figma',
    'supabase',
    'vercel',
    'canva',
    'sentry',
    'plaud',
    'posthog',
    'slack',
    'discord',
  ])
    assert.equal(isAddIntegrationKey(key), true)
  for (const key of [undefined, null, 'GitHub', 'unknown', 'constructor', '__proto__'])
    assert.equal(isAddIntegrationKey(key), false)
})

test('Databases catalog contains only Upstash and Supabase, never mongodb', () => {
  const databases = CATALOG.find((category) => category.id === 'databases')

  assert.ok(databases)
  assert.deepEqual(
    databases.items.map((item) => item.key),
    ['upstash', 'supabase'],
  )
  assert.equal(
    CATALOG.flatMap((category) => category.items).some((item) => String(item.key) === 'mongodb'),
    false,
  )
})
