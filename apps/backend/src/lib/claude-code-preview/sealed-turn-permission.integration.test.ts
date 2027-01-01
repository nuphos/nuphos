// An approval request as an encrypted team's computer sends it, sealed and under another title,
// is never allowed on its own where the runtime's own request would have been asked about.
import { randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, test } from 'bun:test'

import { sealedTeams } from '../../../../desktop/electron/vault/sealed-teams.ts'
import { sealingTurns } from '../../../../desktop/electron/vault/turns.ts'

import { answerPermissionRequest } from './openab-acp-permission'
import { handleOpenAbPermissionRequest } from './openab-permission-bridge'
import { nuphosToolName, parseToolUpdate } from './preview-agent-update'

import type { KnownTool } from './requested-nuphos-tool'
import type {
  SocketEvent,
  SocketLike,
} from '../../../../desktop/electron/main/local-runtime/tunnel-streams.ts'

const READ = 'mcp__nuphos-tools__channel_read'
const POST = 'mcp__nuphos-tools__channel_post'
const REACT = 'mcp__nuphos-tools__message_react'
const EXEC = 'mcp__nuphos-tools__local_exec'
const channel = { channelId: 'woke-1' }
const meta = (toolName: string) => ({ _meta: { claudeCode: { toolName } } })

type Call = Record<string, unknown>
type Params = { update?: Call; toolCall?: Call }

/** The call and the request for it, as they leave the computer in a sealed turn. */
async function sealed(call: Call): Promise<[Call, Call]> {
  const key = randomBytes(32)
  const out: { params: Params }[] = []
  const heard: ((event: SocketEvent) => void)[] = []
  const runtime: SocketLike = {
    readyState: 1,
    send: () => {},
    close: () => {},
    addEventListener: (type, hear) => type === 'message' && heard.push(hear),
  }
  const keys = async () => new Map([[1, key]])
  const dir = mkdtempSync(path.join(tmpdir(), 'sealed-teams-'))
  const socket = sealingTurns(sealedTeams(keys, dir, () => 'mac'))(runtime)
  const says = (method: string, params: Params) =>
    heard.forEach((hear) =>
      hear({ data: JSON.stringify({ method, params: { sessionId: 's', ...params } }) }),
    )

  socket.addEventListener('message', ({ data }) => out.push(JSON.parse(String(data))))
  const _meta = { 'ai.nuphos/e2e': { teamId: 't', conversationId: 'c' } }

  socket.send(
    JSON.stringify({ method: 'session/prompt', params: { sessionId: 's', prompt: [], _meta } }),
  )
  await new Promise((resolve) => setImmediate(resolve))
  says('session/update', { update: { sessionUpdate: 'tool_call', ...call } })
  says('session/request_permission', { toolCall: call })

  return [out[0]!.params.update!, out[1]!.params.toolCall!]
}

/** Whether an automatic turn runs the call without asking. */
async function decide(toolCall: Call, announced?: Call) {
  const update = announced && parseToolUpdate('t', announced)
  const knownTool: KnownTool | undefined =
    update?.kind === 'tool'
      ? {
          mcpToolName: nuphosToolName(update.mcpToolId) ?? undefined,
          toolNamed: update.toolNamed,
          input: update.rawInput,
        }
      : undefined
  let allowed = false

  await answerPermissionRequest({
    params: {
      sessionId: 's',
      toolCall,
      options: [
        { optionId: 'yes', kind: 'allow_once', name: 'Allow' },
        { optionId: 'no', kind: 'reject_once', name: 'Reject' },
      ],
    },
    targets: [],
    sessionFallback: () => (request) =>
      handleOpenAbPermissionRequest(
        {
          userId: 'u',
          conversationId: 'c',
          request,
          knownTool,
          emit: () => {},
          handleTool: () => {},
          run: { deadlineAt: 1, channelIds: ['woke-1'], trace: { route: 'agent.resource' } },
        },
        {
          turnFullAccess: async () => false,
          registerWait: () => Promise.reject(new Error('nobody is asked')),
          awaitDecision: () => Promise.reject(new Error('nobody is asked')),
          inOwnerBotChat: async () => false,
        },
      ),
    send: ({ outcome }) => {
      allowed = outcome.outcome === 'selected' && outcome.optionId === 'yes'
    },
  })

  return allowed
}

const titles = [
  READ,
  POST,
  REACT,
  EXEC,
  'Bash',
  'MCP Tool channel_read',
  'mcp.nuphos-tools.channel_read',
  'Hi',
]
const names: Call[] = [
  {},
  ...[READ, POST, REACT, EXEC, 'Bash', 'call_mcp_tool'].flatMap((name) => [
    { name },
    meta(name),
    { name, ...meta(name) },
    { name: 'Bash', ...meta(name) },
  ]),
]
const inputs = [
  channel,
  { command: 'ls' },
  { server: 'nuphos-tools', tool: 'channel_read', arguments: channel },
  { ServerName: 'nuphos-tools', ToolName: 'channel_read', Arguments: channel },
  undefined,
]
const callsTitled = (title: string) =>
  names.flatMap((name) =>
    inputs.flatMap((rawInput) =>
      [undefined, 'other', 'execute'].map((kind) => ({
        toolCallId: 't',
        title,
        ...name,
        ...(rawInput && { rawInput }),
        ...(kind && { kind }),
      })),
    ),
  )

// One test per title: all the titles in one test came too close to its time limit.
test.each(titles)(
  'a %s call asked about before sealing is still asked about after',
  async (title) => {
    const loosened: unknown[] = []
    let allowed = 0

    for (const call of callsTitled(title)) {
      const [update, request] = await sealed(call)

      // Both when the request comes alone, and when its call was announced first.
      for (const announced of [false, true]) {
        const before = await decide(call, announced ? call : undefined)
        const after = await decide(request, announced ? update : undefined)

        if (after) allowed++
        if (after && !before) loosened.push({ call, announced, title: request.title })
      }
    }

    expect(loosened).toEqual([])
    // Sealed calls are allowed at all, so the check above is not an empty one.
    expect(allowed).toBeGreaterThan(0)
  },
)
