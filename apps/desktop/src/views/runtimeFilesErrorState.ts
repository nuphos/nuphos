const NON_RETRYABLE_CODES = new Set([
  'forbidden_path',
  'invalid_path',
  'runtime_mismatch',
  'runtime_not_found',
  'not_found',
  'file_not_found',
  'not_a_file',
  'not_a_directory',
  'file_too_large',
])

/** Deterministic policy, path, and missing-file rejections will not succeed on retry. */
export function isRetryableRuntimeFileError(errorCode?: string): boolean {
  return !errorCode || !NON_RETRYABLE_CODES.has(errorCode)
}

/** Shows a project-relative path inside /workspace, or the basename alone for other paths. */
export function displayFileLabel(filePath: string): string | null {
  let trimmed = filePath

  while (trimmed.endsWith('/')) trimmed = trimmed.slice(0, -1)
  if (!trimmed || trimmed === '/workspace') return null
  if (trimmed.startsWith('/workspace/')) return trimmed.slice('/workspace/'.length)

  return trimmed.split('/').filter(Boolean).at(-1) ?? null
}
