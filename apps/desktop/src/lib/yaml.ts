import {
  binaryTag,
  CORE_SCHEMA,
  defineMappingTag,
  defineScalarTag,
  dump,
  floatCoreTag,
  intCoreTag,
  legacyMapTag,
  loadAll,
  mergeTag,
  NOT_RESOLVED,
  omapTag,
  pairsTag,
  timestampTag,
  YAMLException,
} from 'js-yaml'

import type { DumpOptions } from 'js-yaml'

// js-yaml 4's integers: a sign is allowed before 0b, 0o and 0x, and a leading 0
// is still decimal (`0755` is 755, not octal as in YAML 1.1).
const V4_INT_PATTERN = /^[-+]?(?:0b[01]+|0o[0-7]+|0x[\da-fA-F]+|\d+)$/
const V4_INT_RADIX: Record<string, number | undefined> = { '0b': 2, '0o': 8, '0x': 16 }

function parseV4Int(source: string): number {
  const sign = source.startsWith('-') ? -1 : 1
  const value = source.replace(/^[-+]/, '')

  if (value === '0') return 0
  const radix = V4_INT_RADIX[value.slice(0, 2)]

  return sign * (radix ? parseInt(value.slice(2), radix) : parseInt(value, 10))
}

function resolveV4Int(source: string): number | typeof NOT_RESOLVED {
  const value = V4_INT_PATTERN.test(source) ? parseV4Int(source) : Number.NaN

  return Number.isFinite(value) ? value : NOT_RESOLVED
}

const v4IntTag = defineScalarTag('tag:yaml.org,2002:int', {
  implicit: true,
  implicitFirstChars: intCoreTag.implicitFirstChars,
  resolve: resolveV4Int,
  identify: intCoreTag.identify,
  represent: intCoreTag.represent,
})

// js-yaml 4 kept a signed float without a leading digit (`-.5`) as a string.
const v4FloatTag = defineScalarTag('tag:yaml.org,2002:float', {
  implicit: true,
  implicitFirstChars: floatCoreTag.implicitFirstChars,
  resolve: (source, isExplicit, tagName) =>
    /^[-+]\.\d/.test(source) ? NOT_RESOLVED : floatCoreTag.resolve(source, isExplicit, tagName),
  identify: floatCoreTag.identify,
  represent: floatCoreTag.represent,
})

// js-yaml 4 loaded `!!set` as an object whose values are all null. js-yaml 5's
// setTag returns a Set instead.
const v4SetTag = defineMappingTag('tag:yaml.org,2002:set', {
  create: legacyMapTag.create,
  addPair: (container, key, value) =>
    value === null ? legacyMapTag.addPair(container, key, value) : 'cannot resolve a set item',
  has: legacyMapTag.has,
  keys: legacyMapTag.keys,
  get: legacyMapTag.get,
  identify: () => false,
})

// js-yaml 5 loads with the plain YAML 1.2 core schema. Add back the YAML 1.1
// types js-yaml 4 loaded by default (merge keys, timestamps as Date, binary,
// omap, pairs, set) and its number forms, so manifests and config files parse
// to the same values.
const LOAD_SCHEMA = CORE_SCHEMA.withTags(
  v4IntTag,
  v4FloatTag,
  mergeTag,
  timestampTag,
  binaryTag,
  omapTag,
  pairsTag,
  v4SetTag,
  legacyMapTag,
)

/** Every document in the stream; empty or comment-only text has none. */
export function loadYamlAll(text: string): unknown[] {
  return loadAll(text, { schema: LOAD_SCHEMA })
}

/**
 * The single document in `text`, as js-yaml 4 returned it: `undefined` when the
 * text is blank, `null` when it holds only comments (js-yaml 5 throws for
 * both). Throws when it holds more than one document.
 */
export function loadYaml(text: string): unknown {
  const documents = loadYamlAll(text)

  if (documents.length > 1) {
    throw new YAMLException('expected a single document in the stream, but found more')
  }
  if (documents.length === 0) return text.trim() === '' ? undefined : null

  return documents[0]
}

export function dumpYaml(value: unknown, options?: DumpOptions): string {
  return dump(value, options)
}
