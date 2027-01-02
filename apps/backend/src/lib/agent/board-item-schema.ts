import { z } from 'zod'

import type { BoardItem } from '@/models/boards'

function validJson(value: unknown, depth = 0): boolean {
  if (depth > 32) return false
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every((entry: unknown) => validJson(entry, depth + 1))
  if (value && typeof value === 'object') {
    return Object.values(value).every((entry: unknown) => validJson(entry, depth + 1))
  }

  return true
}

export const ITEM_DATA_BYTES = 16_384
/** A JSON object, serialized. No size limit: a runner's result is already bounded by its run. */
export const jsonDataSchema = z
  .custom<Record<string, unknown>>(
    (value) => value !== null && typeof value === 'object' && !Array.isArray(value),
    'Expected a JSON object',
  )
  .refine(
    (value) => validJson(value),
    'Item data contains an invalid value or exceeds the nesting limit',
  )
  .transform((value) => JSON.stringify(value))
/** What people, pages and agents may write into an item. */
export const itemDataSchema = jsonDataSchema.refine(
  (json) => Buffer.byteLength(json) <= ITEM_DATA_BYTES,
  'Item data must fit within 16 KiB',
)
export const itemVersion = z
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER - 1)

export const createItemSchema = z.object({ data: itemDataSchema }).strict()
export const updateItemSchema = createItemSchema.extend({ version: itemVersion })
export const deleteItemSchema = z.object({ version: itemVersion }).strict()
export const MAX_ITEMS = 200

export function serializeItem({ id, version, dataJson }: BoardItem) {
  return { id, version, data: JSON.parse(dataJson) as Record<string, unknown> }
}
