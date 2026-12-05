// Run with: cd apps/backend && bun test src/lib/claude-code-preview/model-policy.test.ts
import { expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'

import type { RuntimeModelCatalog } from './runtime-models'

const TEAM = '64b000000000000000000001'
let blocked: string[] = []

useDb({
  db: () => ({
    collection: () => ({ findOne: () => Promise.resolve({ blockedCodexModels: blocked }) }),
  }),
})
const { assertModelAllowed, blockedModels, withoutBlockedModels } = await import('./model-policy')

const catalog: RuntimeModelCatalog = {
  models: [
    { id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex' },
    { id: 'gpt-5.2-mini', name: 'GPT-5.2 Mini' },
  ],
  controls: { modelId: 'gpt-5.2-codex', effort: [], fast: [] },
}

test('a blocked model is rejected with a clear error', async () => {
  blocked = ['gpt-5.2-codex']
  const error = await assertModelAllowed(TEAM, 'codex', 'gpt-5.2-codex').catch((e) => e)

  expect(error).toMatchObject({ status: 403, code: 'model_blocked' })
  expect(String(error.message)).toContain('gpt-5.2-codex')
})

test('an allowed model, no model, or another agent passes', async () => {
  blocked = ['gpt-5.2-codex']
  await assertModelAllowed(TEAM, 'codex', 'gpt-5.2-mini')
  await assertModelAllowed(TEAM, 'codex', undefined)
  await assertModelAllowed(TEAM, 'claude-code', 'gpt-5.2-codex')
  expect(await blockedModels(TEAM, 'claude-code')).toEqual([])
})

test('the catalog hides blocked models and names an allowed default', () => {
  const filtered = withoutBlockedModels(catalog, ['gpt-5.2-codex'])

  expect(filtered.models.map((model) => model.id)).toEqual(['gpt-5.2-mini'])
  expect(filtered.controls?.modelId).toBe('gpt-5.2-mini')
  expect(withoutBlockedModels(catalog, [])).toBe(catalog)
})

test('with no model picked, a blocked runtime default is refused', async () => {
  blocked = ['gpt-5.2-codex']
  const error = await assertModelAllowed(
    TEAM,
    'codex',
    undefined,
    async () => 'gpt-5.2-codex',
  ).catch((e) => e)

  expect(error).toMatchObject({ status: 403, code: 'model_blocked' })
  await assertModelAllowed(TEAM, 'codex', undefined, async () => 'gpt-5.2-mini')
  await assertModelAllowed(TEAM, 'codex', 'gpt-5.2-mini', async () => 'gpt-5.2-codex')
})
