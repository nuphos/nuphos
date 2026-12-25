export function runAntigravityLogin(options?: {
  executable?: string
  env?: Record<string, string | undefined>
  input?: NodeJS.ReadableStream
  emit?: (frame: { type: string; [key: string]: unknown }) => void
  signal?: AbortSignal
}): Promise<void>
