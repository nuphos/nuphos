import {
  binaryTag,
  CORE_SCHEMA,
  dump,
  legacyMapTag,
  loadAll,
  mergeTag,
  omapTag,
  pairsTag,
  timestampTag,
  YAMLException,
} from 'js-yaml'

import type { DumpOptions } from 'js-yaml'

// js-yaml 5 loads with the plain YAML 1.2 core schema. Add back the YAML 1.1
// types js-yaml 4 loaded by default (merge keys, timestamps as Date, binary,
// omap, pairs) so manifests and config files parse to the same values.
const LOAD_SCHEMA = CORE_SCHEMA.withTags(
  mergeTag,
  timestampTag,
  binaryTag,
  omapTag,
  pairsTag,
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
