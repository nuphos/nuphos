/**
 * A list row without what only the open conversation or the server reads.
 * Clients poll the whole list every few seconds, and the runtime attachment
 * and the per-model token breakdown were a third of each row. Lists show only
 * the cost, and the archive log only in the open conversation. The credential selection stays: the desktop chat summary counts
 * it from the polled row.
 */
export function listRow(row: Record<string, unknown>): Record<string, unknown> {
  const {
    // Keep in step with UNLISTED_FIELDS (lib/agent/db/conversations-unlisted.ts): the database
    // no longer reads the ones it names, and this drop stays as the guarantee for any other caller.
    claudeCodePreview: _claudeCodePreview,
    claudeCodePreviewContext: _claudeCodePreviewContext,
    claudeCodePreviewWorkLost: _claudeCodePreviewWorkLost,
    forgottenFailure: _forgottenFailure,
    initialSessionConfig: _initialSessionConfig,
    compactionSummary: _compactionSummary,
    compactionMessageCount: _compactionMessageCount,
    conversationTraceParent: _conversationTraceParent,
    runtimeMigration: _runtimeMigration,
    modelFallback: _modelFallback,
    archiveLog: _archiveLog,
    tokenUsage,
    ...rest
  } = row
  const costUsd = (tokenUsage as { costUsd?: unknown } | undefined)?.costUsd

  return typeof costUsd === 'number' ? { ...rest, tokenUsage: { costUsd } } : rest
}
