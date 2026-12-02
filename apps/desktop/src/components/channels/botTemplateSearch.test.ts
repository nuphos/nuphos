import assert from 'node:assert/strict'
import { test } from 'node:test'

import { filterBotTemplates, groupBotTemplates } from './botTemplateSearch.ts'

import type { BotTemplateCard } from './botTemplates.ts'

const card = (id: string, category: string, extra: Partial<BotTemplateCard> = {}) =>
  ({
    id,
    version: '1.0.0',
    name: id,
    author: 'Nuphos',
    official: true,
    featured: false,
    category,
    avatar: 'nubie.svg',
    summary: '',
    highlights: [],
    examples: [],
    integrations: [],
    ...extra,
  }) as BotTemplateCard

const nubie = card('Nubie', 'Getting started', { summary: 'Shows you around Nuphos.' })
const pip = card('Pip', 'For developers', {
  summary: 'Watches pull requests.',
  integrations: [{ name: 'GitHub', required: true, reason: 'Read checks' }],
})
const scribe = card('Scribe', 'For developers', { highlights: ['Writes the incident timeline'] })

test('an empty query keeps every template', () => {
  assert.deepEqual(filterBotTemplates([nubie, pip], '  '), [nubie, pip])
})

test('every word must match name, summary, highlights or integrations, ignoring case', () => {
  assert.deepEqual(filterBotTemplates([nubie, pip, scribe], 'github'), [pip])
  assert.deepEqual(filterBotTemplates([nubie, pip, scribe], 'INCIDENT time'), [scribe])
  assert.deepEqual(filterBotTemplates([nubie, pip, scribe], 'developers pull'), [pip])
  assert.deepEqual(filterBotTemplates([nubie, pip, scribe], 'nothing here'), [])
})

test('groups keep the catalog order of categories and templates', () => {
  assert.deepEqual(groupBotTemplates([nubie, pip, scribe]), [
    { category: 'Getting started', templates: [nubie] },
    { category: 'For developers', templates: [pip, scribe] },
  ])
})
