import { expect, test } from 'bun:test'

import { redactArrivingShapes } from './arriving'
import { redactTokenShapesIn } from './scan-value'

const VALUE = 'Ab1/'.repeat(10)
const MARK = '[REDACTED:aws-secret]'

test.each<[string, (value: string) => object]>([
  ['the SDK name', (value) => ({ SecretAccessKey: value })],
  ['an aws prefix', (value) => ({ awsSecretAccessKey: value })],
  ['no prefix', (value) => ({ secret_access_key: value })],
  ['dashes', (value) => ({ 'aws-secret-access-key': value })],
  ['one object below', (value) => ({ secretAccessKey: { current: value } })],
  ['a list below', (value) => ({ sessionToken: [{ current: value }] })],
  ['name and value', (value) => ({ env: [{ name: 'AWS_SECRET_ACCESS_KEY', value }] })],
  ['capitalised', (value) => ({ Name: 'AWS_SESSION_TOKEN', Value: value })],
  ['key and value', (value) => ({ key: 'aws_secret_access_key', value })],
  ['a longer setting', (value) => ({ R2_SECRET_ACCESS_KEY: value })],
  ['a key beside a name', (value) => ({ name: 'Mine', key: 'AWS_SECRET_ACCESS_KEY', value })],
])('a value is read with its field: %s', (_, holding) => {
  expect(redactTokenShapesIn(holding(VALUE))).toEqual(holding(MARK))
})

test.each<[string, object]>([
  ['another field', { checksum: VALUE, secretAccessKeyId: VALUE }],
  ['a pair naming something else', { name: 'BUILD_HASH', value: VALUE }],
  ['the field beside a pair', { name: 'aws_secret_access_key', note: VALUE }],
  ['a short value', { sessionToken: { expires: '2030-01-01T00:00:00Z' } }],
])('a value is left alone: %s', (_, value) => {
  expect(redactTokenShapesIn(value)).toEqual(value)
})

const SPELLINGS = [
  'aws_secret_access_key',
  'secret_access_key',
  'aws-secret-access-key',
  'awsSecretAccessKey',
  'session_token',
  'aws-session-token',
  'awsSessionToken',
]

test.each(SPELLINGS)('a plain string is read with the name in it: %s', (name) => {
  expect(redactTokenShapesIn({ output: `${name}=${VALUE}` })).toEqual({ output: `${name}=${MARK}` })
})

test.each(SPELLINGS)('a value still arriving is held after its name: %s', (name) => {
  const shown = `${name}=`

  expect(redactArrivingShapes(shown + VALUE.slice(0, 20), false).pending).toBe(shown.length)
})

// Further than the text kept in front of a value, as in a manifest printed as JSON.
const INDENT = ' '.repeat(80)

const TEXTS: [string, (value: string) => string][] = [
  ['JSON', (value) => `{"awsSecretAccessKey":"${value}"}`],
  ['a JSON pair', (value) => `{"name":"AWS_SECRET_ACCESS_KEY","value":"${value}"}`],
  ['a spaced JSON pair', (value) => `{ "Key": "AWS_SESSION_TOKEN", "Value": "${value}" }`],
  [
    'JSON encoded again',
    (value) => String.raw`{\"name\":\"session_token\",\"value\":\"${value}\"}`,
  ],
  ['YAML', (value) => `- name: AWS_SECRET_ACCESS_KEY\n  value: ${value}`],
  ['quoted YAML', (value) => `- name: "AWS_SECRET_ACCESS_KEY"\n  value: "${value}"`],
  ['a flag', (value) => `deploy --secret-access-key ${value}`],
  ['a space', (value) => `aws configure set aws_secret_access_key ${value}`],
  [
    'a deeply indented pair',
    (value) => `${INDENT}"name": "AWS_SECRET_ACCESS_KEY",\n${INDENT}"value": "${value}"`,
  ],
]

test.each(TEXTS)('a value is read after its name in text: %s', (_, holding) => {
  expect(redactTokenShapesIn({ output: holding(VALUE) })).toEqual({ output: holding(MARK) })
})

test.each(TEXTS)('a value is held however far the text has arrived: %s', (_, holding) => {
  const whole = holding(VALUE)
  const start = whole.indexOf(VALUE)

  for (let at = 1; at < start + VALUE.length; at++) {
    const { text, pending } = redactArrivingShapes(whole.slice(0, at), false)

    expect(text.slice(0, pending)).not.toContain(VALUE.slice(0, 4))
  }
})

test.each([
  'the sessionToken is read from the environment before every request is signed',
  'sessionToken: string\n  value: number',
  '{"name":"AWS_SECRET_ACCESS_KEY","valueFrom":{"secretKeyRef":{"name":"aws"}}}',
])('text without a value is left alone: %s', (output) => {
  expect(redactTokenShapesIn({ output })).toEqual({ output })
})
