import { logEvent } from '@/lib/observability'

/**
 * What the runtime sent is not something this backend reads, such as a frame that is not JSON or a
 * snapshot of another version. That is expected now and then, so it is not logged.
 */
export class UnreadableRuntimeData extends Error {}

/**
 * Logs that text could not be checked for keys. Only the error's name: its message may quote the
 * text. Never throws: logging checks what it writes too, and may fail for the same reason.
 */
export function logRedactionFailure(error: unknown) {
  if (error instanceof UnreadableRuntimeData) return
  try {
    logEvent('error', 'agent.chat.redaction_failed', {
      error_name: error instanceof Error ? error.name : typeof error,
    })
  } catch {
    // The text is held back either way; only the log line is lost.
  }
}
