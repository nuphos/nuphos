/**
 * What a list row never carries: the list route drops these before it answers (listRow), so
 * the database does not send them. They are the bulky ones: a compaction summary, a session's
 * initial config. Keep it in step with the fields listRow drops. Every other caller of this list reads only a few small fields.
 */
export const UNLISTED_FIELDS = {
  initialSessionConfig: 0,
  compactionSummary: 0,
  compactionMessageCount: 0,
  conversationTraceParent: 0,
  runtimeMigration: 0,
  modelFallback: 0,
  resetSuggestion: 0,
  archiveLog: 0,
  timelineEvents: 0,
  claudeCodePreviewContext: 0,
  claudeCodePreviewWorkLost: 0,
  personalHeld: 0,
} as const
