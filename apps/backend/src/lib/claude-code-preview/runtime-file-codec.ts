import { AppError } from '@/lib/errors'

import { RUNTIME_FILE_LIMIT, RUNTIME_FILE_OUTPUT_MAX } from './runtime-file-program'

const unavailable = () =>
  new AppError(
    503,
    'runtime_file_unavailable',
    'Could not reach the computer running this task.',
  )

export type CrossConversationOwner =
  | { ownerSessionId: string }
  | { ownerOpenabSessionId: string }

/**
 * Extracts a cross-conversation owner hint returned by RUNTIME_FILE_PROGRAM.
 * Never exposed to clients: the backend must verify read access to that
 * conversation before re-issuing a scoped read-only request.
 */
export function parseCrossConversationOwner(output: string): CrossConversationOwner | null {
  if (output.length > RUNTIME_FILE_OUTPUT_MAX) return null
  let result: { error?: unknown; ownerSessionId?: unknown; ownerOpenabSessionId?: unknown }

  try {
    result = JSON.parse(output)
  } catch {
    return null
  }
  if (!result || typeof result !== 'object' || result.error !== 'cross_conversation_owner')
    return null
  if (typeof result.ownerSessionId === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(result.ownerSessionId))
    return { ownerSessionId: result.ownerSessionId }
  if (
    typeof result.ownerOpenabSessionId === 'string' &&
    /^[A-Za-z0-9_-]{1,200}$/.test(result.ownerOpenabSessionId)
  )
    return { ownerOpenabSessionId: result.ownerOpenabSessionId }

  return null
}

export function parseRuntimeFile(output: string) {
  if (output.length > RUNTIME_FILE_OUTPUT_MAX) throw unavailable()
  let result: { name?: unknown; data?: unknown; size?: unknown; error?: unknown }

  try {
    result = JSON.parse(output)
  } catch {
    throw unavailable()
  }
  if (!result || typeof result !== 'object') throw unavailable()
  const errors: Record<string, [400 | 403 | 404 | 413, string]> = {
    file_not_found: [404, 'This file was moved or deleted on the computer.'],
    forbidden_path: [403, 'Not allowed to preview this file.'],
    cross_conversation_owner: [403, 'Not allowed to preview this file.'],
    invalid_path: [400, 'Invalid file path.'],
    not_a_file: [400, 'This item is a folder, not a file.'],
    file_too_large: [413, 'File preview is limited to 750 KiB.'],
  }

  if (typeof result.error === 'string') {
    const failure = Object.hasOwn(errors, result.error) ? errors[result.error] : undefined

    if (failure) throw new AppError(failure[0], result.error === 'cross_conversation_owner' ? 'forbidden_path' : result.error, failure[1])
    throw unavailable()
  }
  if (
    typeof result.name !== 'string' ||
    typeof result.data !== 'string' ||
    typeof result.size !== 'number' ||
    !Number.isInteger(result.size) ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(result.data) ||
    result.size > RUNTIME_FILE_LIMIT ||
    result.size < 0 ||
    Buffer.from(result.data, 'base64').length !== result.size
  )
    throw unavailable()

  return { name: result.name, data: result.data, size: result.size }
}

export type RuntimeDirectory = {
  entries: { name: string; kind: 'directory' | 'file' }[]
  truncated: boolean
}

export function parseRuntimeDirectory(output: string): RuntimeDirectory {
  if (output.length > RUNTIME_FILE_OUTPUT_MAX) throw unavailable()
  let result: RuntimeDirectory & { error?: string }

  try {
    result = JSON.parse(output)
  } catch {
    throw unavailable()
  }
  if (result?.error) {
    if (result.error === 'not_a_directory')
      throw new AppError(400, 'not_a_directory', 'This item is a file, not a folder.')
    parseRuntimeFile(output)
  }
  if (
    !result ||
    !Array.isArray(result.entries) ||
    result.entries.length > 500 ||
    typeof result.truncated !== 'boolean' ||
    result.entries.some(
      (entry) =>
        !entry ||
        typeof entry.name !== 'string' ||
        !entry.name ||
        entry.name === '.' ||
        entry.name === '..' ||
        /[\\/\0]/.test(entry.name) ||
        !['file', 'directory'].includes(entry.kind),
    )
  )
    throw unavailable()

  return { entries: result.entries, truncated: result.truncated }
}

export function parseRuntimeStat(output: string) {
  let result: { name?: unknown; size?: unknown; error?: unknown }

  try {
    result = JSON.parse(output)
  } catch {
    throw unavailable()
  }
  if (result.error) parseRuntimeFile(output)
  if (typeof result.name !== 'string' || !Number.isSafeInteger(result.size)) throw unavailable()

  return { name: result.name, size: result.size as number }
}
