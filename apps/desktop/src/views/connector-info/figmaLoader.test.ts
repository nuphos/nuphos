import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

mock.module('../../api.ts', {
  namedExports: {
    api: {
      atlasListFigmaIntegrations: async () => [
        { id: 'figma-1', label: 'Acme Design', handle: 'alex.design', email: 'alex@example.com' },
      ],
    },
  },
})

const { loadFigmaInfo } = await import('./figmaLoader.ts')

test('the Figma info page says the connection can change things, not read-only', async () => {
  const info = await loadFigmaInfo('team', 'figma-1')

  assert.equal(info?.fields.find((field) => field.label === 'Access')?.value, 'Can change things')
})
