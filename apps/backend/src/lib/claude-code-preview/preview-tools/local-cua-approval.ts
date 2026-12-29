// Computer Use asks before it controls each app. The question becomes its own
// approval card that parks the turn like any other decision, so the answer
// resumes the turn on the decider's stream. It waits as a runtime's own prompt does, so
// the Bot chat, Slack and Discord answer it too.
import { turnFullAccess } from '@/lib/agent/auto-mode/store'
import { getLocalActiveAgentRun, runChannels } from '@/lib/agent/run-admission'
import { getActiveAgentRunForSession } from '@/lib/agent/run-store'
import { toolError } from '@/lib/mcp/protocol'

import { ownCardRef, previewToolCall, registerPreviewWait } from '../decision-waiter'
import { OPENAB_PERMISSION_DECISION_TIMEOUT_MS } from '../openab-permission-bridge'
import { listOwnCard } from '../own-card-waits'
import { askableInOwnerBotChat } from '../owner-bot-chat'
import { publishPreviewFrame } from '../run-frame-bridge'
import { needsApproval } from '../tool-approval'
import { unattendedDeniedText } from '../unattended-permission'

import { onAnsweringStream } from './answering-stream'
import { awaitDecisionOnce } from './decision-wait'
import { mayTakeForeground } from './delivery-mode'

import type { PreviewWait } from '../decision-waiter'
import type { PreviewToolContext, PreviewToolModule } from '../preview-tool-context'

export type AppApprovalDeps = {
  bypass: typeof turnFullAccess
  publish: typeof publishPreviewFrame
  register: typeof registerPreviewWait
  await: typeof awaitDecisionOnce
  handOff: typeof onAnsweringStream
  list: typeof listOwnCard
  timeoutMs: number
  ownerBotChat: (ctx: PreviewToolContext) => Promise<boolean>
}

/** The channels the conversation's running turn answers. */
export async function turnChannels(ctx: PreviewToolContext): Promise<string[]> {
  const userId = ctx.conversationOwnerUserId ?? ctx.userId
  const run =
    getLocalActiveAgentRun(userId, ctx.sessionId) ??
    (await getActiveAgentRunForSession(userId, ctx.sessionId))

  return run ? runChannels({ userId, sessionId: ctx.sessionId, streamId: run.streamId }) : []
}

const defaultDeps: AppApprovalDeps = {
  bypass: (...args) => turnFullAccess(...args),
  publish: publishPreviewFrame,
  register: registerPreviewWait,
  await: awaitDecisionOnce,
  handOff: (ctx, streamId) => onAnsweringStream(ctx, streamId),
  list: listOwnCard,
  timeoutMs: OPENAB_PERMISSION_DECISION_TIMEOUT_MS,
  ownerBotChat: async (ctx) =>
    askableInOwnerBotChat({
      ...ctx,
      conversationId: ctx.sessionId,
      run: { channelIds: await turnChannels(ctx) },
    }),
}

/** What a Slack, Discord or Bot chat card offers: allow this call once, or reject it. */
const CARD_OPTIONS = [
  { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
]

/** A card of its own, and the wait that parks the turn until someone answers it. */
function approvalCard(
  ctx: PreviewToolContext,
  deps: AppApprovalDeps,
  call: { title: string; input: unknown },
) {
  const toolCallId = ownCardRef()
  const publish = (frame: Record<string, unknown>) =>
    deps.publish(ctx, { toolCallId, ...frame }).catch(() => {})

  const answer = async (wait: PreviewWait): Promise<boolean> => {
    await publish({
      type: 'tool-approval-request',
      approvalId: `openab:${wait.waitId}`,
      options: CARD_OPTIONS,
    })
    const outcome = await deps.await({
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      waitId: wait.waitId,
      kind: 'agent-permission',
      timeoutMs: deps.timeoutMs,
    })
    const approved =
      outcome.status === 'decided' && outcome.decision.payload.decision === 'approved'

    // The agent's next call follows at once: it must find the turn on the answering stream.
    if (outcome.status === 'decided') await deps.handOff(ctx, outcome.decision.streamId)

    await publish(
      approved
        ? { type: 'tool-output-available', output: { approved } }
        : { type: 'tool-output-error', errorText: 'Not approved' },
    )

    return approved
  }

  const ask = async (): Promise<boolean> => {
    const wait = await deps.register({
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      kind: 'agent-permission',
      ref: toolCallId,
      toolCall: previewToolCall(call.title, call.input),
    })
    // Listed until the turn is on the answering stream: an answer between two looks of the
    // pause watcher would otherwise never move the turn.
    const unlist = await deps.list(wait)

    try {
      return await answer(wait)
    } finally {
      await unlist()
    }
  }

  return { publish, ask }
}

const fullAccess = (ctx: PreviewToolContext, deps: AppApprovalDeps) =>
  deps.bypass(ctx.sessionId, ctx.conversationOwnerUserId ?? ctx.userId, ctx.userId)

export async function approveAppForComputerUse(
  ctx: PreviewToolContext,
  request: { message: string; meta: Record<string, unknown> },
  deps: AppApprovalDeps = defaultDeps,
): Promise<boolean> {
  // Its own card: one call can ask for several apps, and each answer resumes the turn.
  const card = approvalCard(ctx, deps, { title: request.message, input: request.meta.tool_params })

  await card.publish({
    type: 'tool-input-available',
    toolName: 'local_cua',
    // `title` is what the card shows as its heading.
    input: { title: request.message, app: request.meta.tool_params },
  })
  if (await fullAccess(ctx, deps)) {
    // The transcript keeps what the agent was allowed to control without asking.
    await card.publish({
      type: 'authorization-decision',
      decision: 'allow',
      layer: 'bypass',
      reason: 'Full Access is enabled for this conversation.',
    })
    await card.publish({ type: 'tool-output-available', output: { approved: true } })

    return true
  }

  return card.ask()
}

/** Why this call may not run, or undefined once it may: the bridge's rules, decided here. */
const FOREGROUND_UNATTENDED =
  'Not run: this local_cua call may take over the user’s screen, which needs their approval even under Full Access, and nobody is watching this automatic turn. Do the work with background calls, or ask the user in chat.'

async function refusal(
  ctx: PreviewToolContext,
  name: string,
  args: Record<string, unknown>,
  deps: AppApprovalDeps,
): Promise<string | undefined> {
  // Taking over the person's screen is asked about even under Full Access.
  const foreground = name === 'local_cua' && mayTakeForeground(args)

  if (!foreground && (await fullAccess(ctx, deps))) return undefined
  // Nobody is there to answer an automatic turn's card, except in the owner's own Bot chat.
  if (ctx.turnOrigin === 'trigger' && !(await deps.ownerBotChat(ctx)))
    // Full Access would not help a foreground call, so the usual advice to turn it on is wrong.
    return foreground
      ? FOREGROUND_UNATTENDED
      : unattendedDeniedText({ title: `mcp__nuphos-tools__${name}` })
  const card = approvalCard(ctx, deps, { title: name, input: args })

  await card.publish({ type: 'tool-input-available', toolName: name, input: args })

  return (await card.ask()) ? undefined : `Not run: ${name} was not approved.`
}

/**
 * `module` with each tool approved before it runs unless `TOOL_APPROVAL` says otherwise, on
 * every runtime: Full Access runs it, an automatic turn is refused, anyone else is asked on a card.
 * A `local_cua` call that may take the foreground is not covered by Full Access.
 */
export function approvedFirst(
  module: PreviewToolModule,
  deps: AppApprovalDeps = defaultDeps,
): PreviewToolModule {
  return {
    definitions: module.definitions,
    handlers: (ctx) => {
      const handlers = module.handlers(ctx)

      return {
        ...handlers,
        ...Object.fromEntries(
          Object.entries(handlers)
            .filter(([name]) => needsApproval(name))
            .map(([name, handler]) => [
              name,
              async (args: Record<string, unknown>) => {
                const refused = await refusal(ctx, name, args, deps)

                return refused ? toolError(refused) : handler(args)
              },
            ]),
        ),
      }
    },
  }
}
