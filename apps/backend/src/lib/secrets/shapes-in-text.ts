import type { SecretFinding } from './scan-merge.ts'
import type { Range } from './token-start.ts'

export type NuphosFinding = { kind: string; range: Range }

/** What was found in one text, for one that is read with and without names in front of keys. */
export type ShapesInText = {
  /** The token shapes in it, without those joined to a name. */
  found: Map<string, NuphosFinding[]>
  /** Where one of them that has not arrived in full may begin at its end. */
  starts: Map<string, number>
  /** What `redactArrivingShapes` makes of it without those joined to a name. */
  arriving: Map<string, ArrivingText>
}

export type ArrivingText = {
  text: string
  pending: number
  /** What was replaced, where it stands in the text as it came. */
  keys: SecretFinding[]
}
