import assert from 'node:assert/strict'
import { test } from 'node:test'

import { concreteModelChoices } from './modelChoices.ts'

test('runtime Default aliases resolve to an advertised real model without appearing as choices', () => {
  const result = concreteModelChoices(
    [
      { id: 'default', name: 'Default', description: 'Uses Sonnet' },
      { id: 'sonnet', name: 'Sonnet' },
      { id: 'opus', name: 'Opus' },
    ],
    'default',
  )

  assert.equal(result.current, 'sonnet')
  assert.deepEqual(
    result.choices.map((model) => model.name),
    ['Sonnet', 'Opus'],
  )
})

test('a family slot named for a listed relay model checks that model and leaves the slot out', () => {
  const result = concreteModelChoices(
    [
      { id: 'opus', name: 'longcat/LongCat-2.5[1m]', description: 'Custom Opus model' },
      { id: 'fable', name: 'Fable', description: 'Fable 5.2' },
      { id: 'longcat/LongCat-2.5[1m]', name: 'LongCat 2.5 · LongCat', description: 'via magpie' },
      { id: 'group/group', name: '薅羊毛 · routing group', description: 'via magpie' },
    ],
    'opus',
  )

  assert.equal(result.current, 'longcat/LongCat-2.5[1m]')
  assert.equal(result.label, 'LongCat 2.5 · LongCat')
  assert.deepEqual(
    result.choices.map((model) => model.id),
    ['fable', 'longcat/LongCat-2.5[1m]', 'group/group'],
  )
})

test('unknown aliases never invent a selected model or leave Default as an option', () => {
  const result = concreteModelChoices(
    [
      { id: 'default', name: 'Default' },
      { id: 'model', name: 'Model A' },
    ],
    'default',
  )

  assert.equal(result.current, undefined)
  assert.deepEqual(
    result.choices.map((model) => model.id),
    ['model'],
  )
  assert.equal(concreteModelChoices(result.choices, 'model').current, 'model')
})
