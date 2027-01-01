import { expect, test } from 'bun:test'

import { CodexTurnFailedError } from './codex-turn-failure'
import {
  COMPACTION_THRASH_MESSAGE,
  CONTEXT_TOO_LONG_MESSAGE,
  HISTORY_STARTED_OVER_MESSAGE,
} from './plain-failure'
import { OpenAbRpcError } from './openab-acp-errors'
import { classifyPreviewInterruption } from './preview-transcript'

import { formatAgentStreamError } from '@/routes/agent/errors'

// OpenCode through the ACP shim, as logged in production on 2026-11-16.
const OPENCODE_DETAIL =
  '{"message":"OpenCode Go: Upstream request failed: [400003] Input tokens exceed the model context limit.","type":"api_error","code":"context_length_exceeded"}'
const opencode = new OpenAbRpcError(
  `**Internal Error** (code: -32603)\nInternal error: ${OPENCODE_DETAIL}\n> {"errorName":"UnknownError","service":"session"}`,
  -32603,
  { code: -32603, message: `Internal error: ${OPENCODE_DETAIL}` },
)

const overflows = {
  opencode,
  claude: new OpenAbRpcError(
    '**Internal Error** (code: -32603)\nInternal error: Prompt is too long',
    -32603,
  ),
  openai: new OpenAbRpcError(
    "**Internal Error** (code: -32603)\nInternal error: This model's maximum context length is 128000 tokens. However, your messages resulted in 130512 tokens.",
    -32603,
  ),
  // DeepSeek's 8 MB request cap through OpenCode, as the backend logs it (#6296).
  deepseek: new OpenAbRpcError(
    '**Internal Error** (code: -32603)\nInternal error: The total text input size exceeds 8 MB\n> {"errorName":"APIError","service":"session"}',
    -32603,
  ),
  codex: new CodexTurnFailedError(
    "Codex ran out of room in the model's context window. Start a new thread or clear earlier history before retrying.",
  ),
}

const beyondCompaction = {
  // The agent's CLI, when even compacting its history would not fit (#6296).
  compaction: new OpenAbRpcError(
    '**Internal Error** (code: -32603)\nInternal error: Conversation history too large to compact',
    -32603,
  ),
  // The same, when the history stays too large even with media stripped.
  strippedCompaction: new OpenAbRpcError(
    '**Internal Error** (code: -32603)\nInternal error: Session too large to compact - context exceeds model limit even after stripping media',
    -32603,
  ),
}

test('a history too large to compact says the next message starts from the recent part', () => {
  for (const error of Object.values(beyondCompaction)) {
    expect(formatAgentStreamError(error)).toBe(HISTORY_STARTED_OVER_MESSAGE)
    expect(classifyPreviewInterruption(error, false).message).toBe(HISTORY_STARTED_OVER_MESSAGE)
  }
})

test('a conversation too long for the model is one plain sentence, live and stored alike', () => {
  for (const [agent, error] of Object.entries(overflows)) {
    expect([agent, formatAgentStreamError(error)]).toEqual([agent, CONTEXT_TOO_LONG_MESSAGE])
    expect([agent, classifyPreviewInterruption(error, false).message]).toEqual([
      agent,
      CONTEXT_TOO_LONG_MESSAGE,
    ])
  }
})

test("the provider's own text never reaches the user", () => {
  for (const shown of [
    formatAgentStreamError(opencode),
    classifyPreviewInterruption(opencode, false).message,
  ]) {
    expect(shown).not.toContain('OpenCode Go')
    expect(shown).not.toContain('400003')
    expect(shown).not.toContain('context_length_exceeded')
  }
})

test('a stopped turn is still reported as stopped', () => {
  expect(classifyPreviewInterruption(opencode, true).reason).toBe('cancelled')
})

// Claude Code's own advice names a variable Nuphos sets, which the user cannot change.
const THRASHING =
  'Autocompact is thrashing: the context refilled to the limit within 3 turns of the previous compact, 3 times in a row. The CLAUDE_CODE_AUTO_COMPACT_WINDOW variable, set in the environment that Claude Code started in, limits the context to 200K tokens. If your model accepts more tokens, raise the value and restart Claude Code. Otherwise, a file or tool output is likely too large: try reading in smaller chunks, or use /clear to start fresh.'

test("a compaction loop is said plainly, without Claude Code's environment advice", () => {
  const error = new OpenAbRpcError(
    `**Internal Error** (code: -32603)\nInternal error: ${THRASHING}\n> {"errorKind":"invalid_request"}`,
    -32603,
  )

  expect(formatAgentStreamError(error)).toBe(COMPACTION_THRASH_MESSAGE)
  expect(classifyPreviewInterruption(error, false).message).toBe(COMPACTION_THRASH_MESSAGE)
})
