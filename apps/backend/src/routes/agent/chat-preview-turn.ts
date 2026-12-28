import { randomUUID } from 'node:crypto'

import './chat-preview-autonomous-runs'

import { recordLocalRuntimeTurn } from '@/lib/agent/devices/local-runtime/activity'
import { takeSteerSender } from '@/lib/agent/steer-senders'
import {
  previewRuntimeObservability,
  runClaudeCodePreviewPrompt,
} from '@/lib/claude-code-preview/agent-chat-runtime'
import { withoutEmptyTurnSentinel } from '@/lib/claude-code-preview/codex-turn-failure'
import { handleOpenAbPermissionRequest } from '@/lib/claude-code-preview/openab-permission-bridge'
import { consumeTurnUsage } from '@/lib/claude-code-preview/preview-agent-update'
import {
  createPreviewAssistantPartAccumulator,
  interruptToolSteps,
} from '@/lib/claude-code-preview/preview-transcript'
import { watchPreviewTurnPauses } from '@/lib/claude-code-preview/preview-turn-pause'
import { fallBackAfterFailure } from '@/lib/claude-code-preview/runtime-fallback'
import { noteOutdated, queuedRefusal, resentAfter } from '@/lib/claude-code-preview/runtime-refusal'
import { recordedReceipt, steeringReceipt } from '@/lib/claude-code-preview/steering-receipt'
import { createTurnDiagnostics } from '@/lib/claude-code-preview/turn-diagnostics'
import { RunHandoff } from '@/lib/lifecycle'
import { appendMcpServerNotices } from '@/lib/mcp/declaration-budget'

import { previewTurnAccess, renewPreviewTurnEnv } from './chat-preview-access'
import {
  finishPreviewTurn,
  persistHandedOffPreviewTurn,
  persistInterruptedPreviewTurn,
} from './chat-preview-finish'
import { installPreviewFrameConsumer } from './chat-preview-frame-consumer'
import {
  CONNECTION_LOST_TOOL_ERROR,
  HANDED_OFF,
  HANDED_OFF_TOOL_ERROR,
  handedOff,
  lostToReattach,
} from './chat-preview-handoff'
import { carriedUserMessages, preparePreviewTurn } from './chat-preview-prepare'
import { createPreviewRunState, createPreviewToolLog, queuedHandOff } from './chat-preview-run'
import { handlePreviewToolUpdate, trackSteerCutOff } from './chat-preview-tool-update'
import { appendAgentRunError, appendAgentRunPhase } from './run-frames'
import { turnSnapshots } from './turn-snapshots'

import type { PreviewChatTurnArgs, TurnEnd } from './chat-preview-run'
import type { PreviewDecision } from '@/lib/claude-code-preview/decision-waiter'
import type { OpenAbPermissionHandler } from '@/lib/claude-code-preview/openab-acp-session'
import type { UIMessage } from 'ai'

export type { PreviewChatTurnArgs } from './chat-preview-run'

export async function runClaudeCodePreviewChatTurn(args: PreviewChatTurnArgs): Promise<TurnEnd> {
  const { run, sessionId, teamId, userId } = args
  const actorUserId = args.actorUserId ?? userId
  const requestId = run.trace?.requestId ?? randomUUID()
  const startedAt = Date.now()
  const acc = { text: '', reasoning: '' }
  const orderedParts = createPreviewAssistantPartAccumulator()
  const toolLog = createPreviewToolLog()
  const state = createPreviewRunState({ run, userId, sessionId })
  const tracking = turnSnapshots(run, { sessionId, runtimeId: args.endpoint.runtimeId })
  const diagnostic = createTurnDiagnostics(
    { streamId: run.streamId, startedAt, runtimeId: args.endpoint.runtimeId },
    () => ({
      ...previewRuntimeObservability(teamId, args.endpoint.provider, [args.endpoint.url]),
      toolSteps: () => toolLog.list(),
      aborted: state.signal.aborted,
    }),
  )
  const pauses = new AbortController()
  const steered: UIMessage[] = []
  const steer = trackSteerCutOff(state.emit, toolLog)
  const handOff = queuedHandOff(args, state)

  appendAgentRunPhase(run, 'connecting-model')
  const [prepared, desktops] = await Promise.all([preparePreviewTurn(args, requestId), tracking])
  const clearActiveTurn = () => prepared.clearActiveTurn()

  installPreviewFrameConsumer(state, toolLog, prepared.memory)

  const access = await previewTurnAccess(args, prepared, () => state.unbind())

  if (args.endpoint.local)
    void recordLocalRuntimeTurn({
      ownerUserId: args.endpoint.local.userId,
      deviceId: args.endpoint.local.deviceId,
      teamId,
      sessionId,
      actorUserId,
    })
  steered.push(...carriedUserMessages(prepared.carried))
  if (prepared.carried.length > 0) state.personJoined()
  appendAgentRunPhase(run, 'thinking')
  const adopt = (decision: PreviewDecision) => {
    if (state.onResume(decision)) args.onRunHandoff?.(state.current())
  }

  void watchPreviewTurnPauses({
    userId,
    sessionId,
    signal: pauses.signal,
    onPause: (wait) => {
      state.onPause(wait)
    },
    onResume: (_wait, decision) => {
      adopt(decision)
    },
  })

  const handleTool = (update: Parameters<typeof handlePreviewToolUpdate>[2]) => {
    handlePreviewToolUpdate(state.emit, toolLog, update)
    if (toolLog.list().some((step) => step.toolCallId === update.toolCallId)) {
      orderedParts.appendTool(update.toolCallId)
    }
  }
  const permissionRequest: OpenAbPermissionHandler = (request) =>
    handleOpenAbPermissionRequest({
      // Asking means the agent started on this send: it leaves the queue first.
      beforeAsk: handOff.take,
      userId: actorUserId,
      conversationOwnerUserId: userId,
      conversationId: sessionId,
      request,
      knownTool: toolLog.states.get(request.toolCall.toolCallId),
      emit: state.emit,
      handleTool,
      signal: state.signal,
      onDecision: adopt,
      run,
    })
  const systemPrompt = appendMcpServerNotices(prepared.systemPrompt, access.notices)
  const promptOnce = () =>
    runClaudeCodePreviewPrompt({
      teamId,
      conversationId: sessionId,
      turnKey: requestId,
      userId: actorUserId,
      conversationOwnerUserId: userId,
      locale: args.locale,
      message: prepared.message,
      text: prepared.text,
      attachments: prepared.attachments,
      freshSessionMessage: prepared.freshSessionMessage,
      endpoint: args.endpoint,
      mcpServers: access.mcpServers,
      runtime: { provider: args.endpoint.provider ?? 'claude-code', env: access.runtimeEnv },
      renewRuntimeEnv: renewPreviewTurnEnv(args, prepared),
      ...(systemPrompt ? { systemPrompt } : {}),
      signal: state.signal,
      onTextDelta: (delta, metadata) => {
        diagnostic.progress()
        void handOff.take()
        steer.observe()
        acc.text += delta
        if (orderedParts.appendText(delta, metadata)) {
          state.emit({ type: 'text-start', messageId: metadata?.messageId, phase: metadata?.phase })
        }
        state.emit({ type: 'text-delta', delta })
      },
      onAgentUpdate: (update) => {
        if (update.kind === 'runtime-state') {
          diagnostic.observe()
          state.emit({ type: 'runtime-state', snapshot: desktops.with(update.snapshot) })

          return
        }
        if (!consumeTurnUsage(update, args.onTurnUsage)) return
        steer.observe(update)
        if (update.kind === 'steering') {
          // Placed in order now, attributed once its sender is read back by id.
          const placed = steeringReceipt(update.id, update.text)

          orderedParts.appendSteering(placed)
          state.personJoined()
          void takeSteerSender(sessionId, update.id).then((recorded) => {
            const receipt = recordedReceipt(placed, recorded)

            orderedParts.appendSteering(receipt)
            state.emit({ type: 'data-steering', data: receipt })
          })

          return
        }
        diagnostic.progress()
        void handOff.take()
        if (update.kind === 'thought') {
          acc.reasoning += update.text
          orderedParts.appendReasoning(update.text)
          state.emit({ type: 'reasoning-delta', delta: update.text })

          return
        }
        handleTool(update)
      },
      onPermissionRequest: permissionRequest,
    })

  const persistInterrupted = async (error: unknown) =>
    persistInterruptedPreviewTurn({
      ...args,
      run: state.current(),
      text: acc.text,
      reasoning: acc.reasoning,
      orderedParts: withoutEmptyTurnSentinel(
        orderedParts.materialize(interruptToolSteps(toolLog.list())),
      ),
      toolSteps: toolLog.list(),
      finalStepStart: 0,
      steered,
      error,
      diagnostics: await diagnostic.finish(error),
      emit: state.emit,
      provider: args.endpoint.provider ?? 'claude-code',
    })
  const persistHandedOff = (toolError: string) =>
    persistHandedOffPreviewTurn({
      ...args,
      run: state.current(),
      provider: args.endpoint.provider ?? 'claude-code',
      orderedParts: orderedParts.materialize(interruptToolSteps(toolLog.list(), toolError)),
      steered,
    })
  const prompt = promptOnce()

  try {
    if ((await Promise.race([prompt, handedOff(state.signal)])) === HANDED_OFF) {
      pauses.abort()
      state.unbind()
      // The turn runs on here until shutdown hands it on with this replica's connection.
      prompt.catch(() => {})
      await persistHandedOff(HANDED_OFF_TOOL_ERROR)
      await clearActiveTurn()

      return
    }
  } catch (err) {
    pauses.abort()
    if (lostToReattach(err, state.signal)) {
      await persistHandedOff(CONNECTION_LOST_TOOL_ERROR)
      await clearActiveTurn()
      state.finish()

      return toolLog.list().length ? 'connection-lost-after-tools' : 'connection-lost'
    }
    await noteOutdated(err, args.endpoint.local)
    const resent = resentAfter(err, args, { ...acc, tools: toolLog.list().length })
    const requeued = resent && (await handOff.requeue(prepared.carried, steered, false, err))

    if (!resent) await persistInterrupted(err)

    state.unbind()
    await clearActiveTurn()
    if (!state.handedOff()) await fallBackAfterFailure(sessionId, err, actorUserId)
    // Handoff errors belong to the continuation; the original run is closed.
    if (!state.handedOff()) throw queuedRefusal(err, requeued)
    appendAgentRunError(state.current(), queuedRefusal(err, requeued))
    state.finish()

    return
  }
  // Withheld with no Stop, as computer access ended: the run stops as if Stop had been pressed.
  if ((await prompt).unsent) state.current().abortController.abort()
  if (state.signal.aborted && !(state.signal.reason instanceof RunHandoff)) {
    pauses.abort()
    try {
      if (!(await prompt).unsent || !(await handOff.requeue(prepared.carried, steered, true)))
        await persistInterrupted(state.signal.reason)
    } finally {
      await clearActiveTurn()
    }
    state.finish()

    return 'cancelled'
  }
  pauses.abort()
  await prepared.openPromptSuggestion()
  try {
    await finishPreviewTurn({
      ...args,
      requestId,
      text: acc.text,
      reasoning: acc.reasoning,
      orderedParts: orderedParts.materialize(toolLog.list()),
      toolSteps: toolLog.list(),
      finalStepStart: 0,
      steered,
      memory: prepared.memory,
      emit: state.emit,
      onRuntimeComplete: state.finish,
      provider: args.endpoint.provider ?? 'claude-code',
    })
  } finally {
    await clearActiveTurn()
  }
  state.finish()

  // A Stop on the runtime settles the prompt without aborting this run.
  return (await prompt).stopReason === 'cancelled' ? 'cancelled' : undefined
}
