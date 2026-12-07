import { BOT_AVATARS, botAvatarLabel } from '../../../lib/botAvatars.ts'

import type { Part, ToolPart } from './parts.ts'

export type SettingsChangeField = 'name' | 'avatar' | 'instructions'
export type SettingsChange = { field: SettingsChangeField; from: string; to: string }

const FIELDS: SettingsChangeField[] = ['name', 'avatar', 'instructions']
// Agent runtimes with bound tools call it by these names.
const UPDATE_SELF = /(^|__|: )update_self$/

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

// The result arrives as an object, as JSON text, or as MCP text content.
function result(output: unknown): Record<string, unknown> | null {
  if (typeof output === 'string') {
    try {
      return record(JSON.parse(output))
    } catch {
      return null
    }
  }
  if (Array.isArray(output)) {
    const text = output.find((item) => record(item)?.type === 'text') as
      { text?: unknown } | undefined

    return typeof text?.text === 'string' ? result(text.text) : null
  }

  return record(output)
}

/** What a Bot changed about itself in this call, field by field; none when the call changed nothing or failed. */
export function settingsChanges(part: ToolPart): SettingsChange[] {
  if (part.state !== 'output-available' || !UPDATE_SELF.test(part.toolName)) return []
  const changes = record(result(part.output)?.changes)

  if (!changes) return []

  return FIELDS.flatMap((field) => {
    const entry = record(changes[field])

    return typeof entry?.from === 'string' && typeof entry.to === 'string'
      ? [{ field, from: entry.from, to: entry.to }]
      : []
  })
}

export function isSettingsChangePart(part: Part): boolean {
  return part.type === 'tool' && settingsChanges(part).length > 0
}

export type DiffLine = { kind: 'same' | 'removed' | 'added'; text: string }

// Past this many lines on either side a full diff is not worth its cost: show the old lines removed and the new added.
const DIFF_LIMIT = 400

function replaced(a: string[], b: string[]): DiffLine[] {
  return [
    ...a.map((text) => ({ kind: 'removed' as const, text })),
    ...b.map((text) => ({ kind: 'added' as const, text })),
  ]
}

// lcs[i][j]: the longest run of kept lines in a[i..] and b[j..].
function lcsTable(a: string[], b: string[]): number[][] {
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))

  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
  }

  return lcs
}

// How many lines the two texts share at the start and at the end.
function commonEnds(a: string[], b: string[]): [number, number] {
  let head = 0

  while (head < a.length && head < b.length && a[head] === b[head]) head += 1
  let tail = 0

  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail += 1

  return [head, tail]
}

/** The lines of `from` and `to` in order, each marked as kept, removed or added. */
export function lineDiff(from: string, to: string): DiffLine[] {
  const all = [from, to].map((text) => (text === '' ? [] : text.split(/\r?\n/)))
  const [head, tail] = commonEnds(all[0], all[1])
  const a = all[0].slice(head, all[0].length - tail)
  const b = all[1].slice(head, all[1].length - tail)
  const kept = (lines: string[]): DiffLine[] => lines.map((text) => ({ kind: 'same', text }))

  if (a.length > DIFF_LIMIT || b.length > DIFF_LIMIT) {
    return [
      ...kept(all[0].slice(0, head)),
      ...replaced(a, b),
      ...kept(all[0].slice(all[0].length - tail)),
    ]
  }
  const lcs = lcsTable(a, b)
  const lines: DiffLine[] = kept(all[0].slice(0, head))
  let i = 0
  let j = 0

  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      lines.push({ kind: 'same', text: a[i] })
      i += 1
      j += 1
    } else if (j >= b.length || (i < a.length && lcs[i + 1][j] >= lcs[i][j + 1])) {
      lines.push({ kind: 'removed', text: a[i] })
      i += 1
    } else {
      lines.push({ kind: 'added', text: b[j] })
      j += 1
    }
  }

  return [...lines, ...kept(all[0].slice(all[0].length - tail))]
}

/** A stored face: a catalog character shows by its file and name; any other value is a photo someone uploaded. */
export function avatarFace(value: string): { file: string; label: string } | null {
  const file = BOT_AVATARS.find((candidate) => candidate === `${value}.svg`)

  return file ? { file, label: botAvatarLabel(file) } : null
}
