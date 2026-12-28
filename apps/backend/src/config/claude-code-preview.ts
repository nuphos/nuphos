import { optional } from './env'

import type { ClaudeCodePreviewConfig } from '@/lib/claude-code-preview/gate'

import { resolveDevelopmentRuntimeEndpoint } from '@/lib/claude-code-preview/gate'

const DEFAULT_AUTO_COMPACT_WINDOW = 200_000

/** A server may raise the window only: a 100k one left a compacted Bot no room to work (#4116). */
function autoCompactWindow(): number {
  const tokens = Number(optional('CLAUDE_CODE_AUTO_COMPACT_WINDOW'))

  return Number.isSafeInteger(tokens) && tokens > DEFAULT_AUTO_COMPACT_WINDOW
    ? tokens
    : DEFAULT_AUTO_COMPACT_WINDOW
}

export function claudeCodePreviewConfig(): ClaudeCodePreviewConfig {
  return {
    autoCompactWindow: autoCompactWindow(),
    developmentControlKey:
      process.env.NODE_ENV === 'production' ? undefined : optional('NUPHOS_CLAUDE_CONTROL_KEY'),
    codexDevelopmentControlKey:
      process.env.NODE_ENV === 'production' ? undefined : optional('NUPHOS_CODEX_CONTROL_KEY'),
    codexDevelopmentRuntimeEndpoint:
      process.env.NODE_ENV === 'production'
        ? undefined
        : resolveDevelopmentRuntimeEndpoint(
            optional('CODEX_RUNTIME_DEV_URL'),
            optional('CODEX_RUNTIME_DEV_AUTH_KEY'),
            'CODEX_RUNTIME',
          ),
    developmentRuntimeEndpoint:
      process.env.NODE_ENV === 'production'
        ? undefined
        : resolveDevelopmentRuntimeEndpoint(
            optional('CLAUDE_CODE_RUNTIME_DEV_URL'),
            optional('CLAUDE_CODE_RUNTIME_DEV_AUTH_KEY'),
          ),
  }
}
