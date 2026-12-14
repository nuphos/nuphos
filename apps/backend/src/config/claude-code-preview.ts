import { optional } from './env'

import type { ClaudeCodePreviewConfig } from '@/lib/claude-code-preview/gate'

import { resolveDevelopmentRuntimeEndpoint } from '@/lib/claude-code-preview/gate'

export function claudeCodePreviewConfig(): ClaudeCodePreviewConfig {
  return {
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
