import assert from 'node:assert/strict'
import { test } from 'node:test'

import { dumpYaml, loadYaml, loadYamlAll } from './yaml.ts'

test('blank text loads as undefined and comment-only text as null', () => {
  assert.equal(loadYaml(''), undefined)
  assert.equal(loadYaml(' \n'), undefined)
  assert.equal(loadYaml('# only a comment\n'), null)
  assert.equal(loadYaml('---'), null)
})

test('loading more than one document throws', () => {
  assert.throws(() => loadYaml('a: 1\n---\nb: 2\n'), /expected a single document/)
})

test('scalars resolve as before', () => {
  const doc = loadYaml(
    [
      'bools: [true, false, yes, no, on, off, True]',
      'nulls: [null, ~, Null, ""]',
      'ints: [0755, 0o17, 0x1F, 1_000, -1, +3]',
      'floats: [1e3, .5, .inf, -.Inf, .nan]',
      'strings: [12:30, "0755", y, n]',
    ].join('\n'),
  )

  assert.deepEqual(doc, {
    bools: [true, false, 'yes', 'no', 'on', 'off', true],
    nulls: [null, null, null, ''],
    ints: [755, 15, 31, '1_000', -1, 3],
    floats: [1000, 0.5, Infinity, -Infinity, NaN],
    strings: ['12:30', '0755', 'y', 'n'],
  })
})

test('integers keep the js-yaml 4 forms', () => {
  const doc = loadYaml(
    [
      'binary: [0b101, -0b1, +0b11]',
      'hex: [-0x1F, +0x10]',
      'octal: [-0o7, +0o10]',
      'leadingZero: [0755, -0755, 007]',
      'explicit: !!int -0b1',
      'strings: [0B1, 0X1F, 0b2, 0x, 0o8]',
    ].join('\n'),
  )

  assert.deepEqual(doc, {
    binary: [5, -1, 3],
    hex: [-31, 16],
    octal: [-7, 8],
    leadingZero: [755, -755, 7],
    explicit: -1,
    strings: ['0B1', '0X1F', '0b2', '0x', '0o8'],
  })
})

test('a signed float without a leading digit stays a string, as in js-yaml 4', () => {
  assert.deepEqual(loadYaml('[-.5, +.5, .5, -0.5]'), ['-.5', '+.5', 0.5, -0.5])
})

test('!!set loads as an object with null values', () => {
  assert.deepEqual(loadYaml('a: !!set {x, y}\nb: !!set\n  ? z\n'), {
    a: { x: null, y: null },
    b: { z: null },
  })
  assert.throws(() => loadYaml('a: !!set {x: 1}'))
})

test('timestamps load as dates', () => {
  const text = 'created: 2024-01-02T03:04:05Z\nday: 2024-01-02\n'
  const doc = loadYaml(text) as Record<string, unknown>

  assert.deepEqual(doc.created, new Date('2024-01-02T03:04:05Z'))
  assert.deepEqual(doc.day, new Date('2024-01-02T00:00:00Z'))
})

test('merge keys are resolved', () => {
  const doc = loadYaml('base: &base {cpu: 1, mem: 2}\npod:\n  <<: *base\n  mem: 4\n')

  assert.deepEqual(doc, { base: { cpu: 1, mem: 2 }, pod: { cpu: 1, mem: 4 } })
})

test('a manifest stream keeps its empty documents', () => {
  const manifest = [
    '---',
    '# Source: chart/templates/a.yaml',
    '---',
    'apiVersion: v1',
    'kind: ConfigMap',
    '---',
    '',
    '---',
    'apiVersion: v1',
    'kind: Secret',
  ].join('\n')

  assert.deepEqual(loadYamlAll(manifest), [
    null,
    { apiVersion: 'v1', kind: 'ConfigMap' },
    null,
    { apiVersion: 'v1', kind: 'Secret' },
  ])
  assert.deepEqual(loadYamlAll(''), [])
})

test('dumped values load back unchanged', () => {
  const expected = {
    dash: '--x',
    words: { yes: 'yes', on: 'on', no: 'no' },
    octal: '0755',
    number: 1e21,
    empty: '',
    multiline: 'line1\nline2',
    lead: '  lead',
    colon: 'a: b',
    hash: '#c',
    star: '*star',
    tilde: '~',
    null: 'null',
    long: 'x'.repeat(120),
    sentence: 'word '.repeat(30),
    underscore: '1_000',
    date: new Date('2024-01-01T00:00:00Z'),
    list: [1, 'two', { three: 3 }],
  }
  const value = { ...expected, dropped: undefined }

  assert.deepEqual(loadYaml(dumpYaml(value, { skipInvalid: true })), expected)
})
