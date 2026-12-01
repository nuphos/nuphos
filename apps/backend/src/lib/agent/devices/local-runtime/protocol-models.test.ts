import { expect, test } from 'bun:test'

import { localRuntimeStatusSchema } from './protocol'

test('an effort choice with an empty value is left out, not the whole model list', () => {
  const id = '["opencode-go","kimi-k3"]'
  const parsed = localRuntimeStatusSchema.parse({
    agents: {
      dsh: {
        cli: { installed: true, loggedIn: true },
        models: {
          models: [{ id, name: 'Kimi K3' }],
          defaultModel: id,
          controls: {
            [id]: {
              defaultEffort: '',
              effort: [
                { value: '', name: 'Provider default' },
                { value: 'max', name: 'Max' },
              ],
              fast: [],
            },
          },
        },
      },
    },
  })

  expect(parsed.agents.dsh?.models?.models).toEqual([{ id, name: 'Kimi K3' }])
  expect(parsed.agents.dsh?.models?.controls[id]?.effort).toEqual([{ value: 'max', name: 'Max' }])
})
