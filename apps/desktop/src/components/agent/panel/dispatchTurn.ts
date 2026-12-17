import { getActiveDiagramId } from '../../../architecture/activeDiagram.ts'
import { t } from '../../../i18n/index.ts'
import { track, trackError } from '../../../lib/analytics.ts'
import { keepCallMessageVisible } from '../../../lib/live-voice/callStore.ts'
import { answeringInbox } from '../../../views/inbox/useInbox.ts'
import { toast } from '../../ui/toast.ts'

import { makeAttachmentTurn } from './attachments.ts'
import { supersedePendingApprovals, finalizeIncompleteTools } from './clientTools.ts'
import {
  failQueued,
  rememberDispatchedDraft,
  rememberSideSend,
  showQueued,
} from './queuedAutoSend.ts'
import { INTERRUPTED_TOOL_MESSAGE, newAgentStreamId } from './stall.ts'
import { getAgentLocale } from './textUtils.ts'
import { toPersistedMessages, toUiMessages } from './toUiMessages.ts'

import type { PanelCtx } from './ctx'
import type { Message } from './model'
import type { TransferUploadPart } from './parts'
import type { AgentMessageMention } from '../../../api/agent-types'

// Each tab's latest fork history import, which a message sent meanwhile waits for.
const forkImports = new Map<string, Promise<void>>()

/** The tab's latest fork history import, if it has one. */
export const forkImport = (tabId: string) => forkImports.get(tabId)

/** `decisionReplyTo`: the question a card's answer names. */
export type DispatchTurnCtx = { decisionReplyTo?: string } & Pick<
  PanelCtx,
  | 'currentUser'
  | 'credentialAccessRef'
  | 'kubeContextRef'
  | 'sendableCredentialAccess'
  | 'setTabs'
  | 'stoppedRunIdsRef'
  | 'syncTranscriptNow'
  | 'tabsRef'
  | 'teamId'
  | 'uploadingTabsRef'
  | 'urlRef'
>

export async function runDispatchTurn(
  ctx: DispatchTurnCtx,
  tabId: string,
  text: string,
  filePaths: string[],
  turnKind?: Message['turnKind'],
  mentions?: AgentMessageMention[],
) {
  const {
    currentUser,
    credentialAccessRef,
    kubeContextRef,
    sendableCredentialAccess,
    setTabs,
    stoppedRunIdsRef,
    syncTranscriptNow,
    tabsRef,
    teamId,
    uploadingTabsRef,
    urlRef,
  } = ctx

  const trimmed = text.trim()

  if (!trimmed && filePaths.length === 0) return
  // Every attachment, images included, goes via the transfer store; the runtime gets local files.
  if (filePaths.length > 0 && !teamId) {
    toast.error(t('No team selected'), t('Select a team before attaching files.'))

    return
  }
  const tab = tabsRef.current.find((t) => t.id === tabId)

  if (!tab || tab.readOnly) return
  stoppedRunIdsRef.current.delete(tab.sessionId)

  const { messageId, optimisticPart, buildUserMsg, runUpload } = makeAttachmentTurn(
    text,
    filePaths,
    teamId!,
    { turnKind, currentUser, mentions },
  )
  const baseMessages =
    tab.runtimeState?.schemaVersion === 2
      ? tab.messages
      : supersedePendingApprovals(finalizeIncompleteTools(tab.messages, INTERRUPTED_TOOL_MESSAGE))

  keepCallMessageVisible(tab.sessionId, messageId)
  let uploadPart: TransferUploadPart | null = null

  if (filePaths.length > 0) {
    // Mark the tab busy so a second send queues instead of racing the upload.
    uploadingTabsRef.current.add(tabId)
    // Surface the message + loading card before the (potentially slow) upload.
    setTabs((prev) =>
      prev.map((t) =>
        t.id === tabId ? { ...t, messages: [...baseMessages, buildUserMsg(optimisticPart())] } : t,
      ),
    )
    try {
      uploadPart = await runUpload()
    } catch (err) {
      uploadingTabsRef.current.delete(tabId)
      // Patch the card to error against the latest tab state, then persist so
      // a reopened conversation doesn't show a stale uploading card.
      const current = tabsRef.current.find((t) => t.id === tabId)
      const patchedMessages = (current?.messages ?? []).map((m) =>
        m.id === messageId
          ? {
              ...m,
              parts: m.parts.map((p) =>
                p.type === 'transfer-upload'
                  ? {
                      ...p,
                      status: 'error' as const,
                      files: p.files.map((f) => ({ ...f, status: 'failed' })),
                    }
                  : p,
              ),
            }
          : m,
      )

      setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, messages: patchedMessages } : t)))
      if (current) syncTranscriptNow({ ...current, messages: patchedMessages })
      toast.apiError(t('Upload failed'), err)

      return
    }
    uploadingTabsRef.current.delete(tabId)
  }

  track('agent_message_sent', {
    message_length: trimmed.length,
    file_count: filePaths.length,
    has_files: filePaths.length > 0,
    turn_index: tab.messages.length,
  })
  const userMsg = buildUserMsg(uploadPart)
  const streamId = newAgentStreamId()
  const streamStartedAt = Date.now()

  rememberDispatchedDraft(streamId, { id: messageId, text, filePaths, turnKind })
  // Patch the optimistic message by id against the latest tab state (it was
  // already rendered for uploads); append for the no-attachment case.
  const current = tabsRef.current.find((t) => t.id === tabId) ?? tab
  const nextMessages = current.messages.some((m) => m.id === messageId)
    ? current.messages.map((m) => (m.id === messageId ? userMsg : m))
    : [...baseMessages, userMsg]
  const credentialAccess = sendableCredentialAccess(
    credentialAccessRef.current.get(tab.sessionId) ?? tab.credentialAccess,
  )

  // The Inbox badge drops the question this answers at once; a failed send shows it again.
  const startTurn = (messages: Message[]) =>
    answeringInbox(
      ctx.decisionReplyTo,
      window.api.agentStart({
        decisionReplyTo: ctx.decisionReplyTo,
        streamId,
        sessionId: tab.sessionId,
        agentRuntime: tab.agentRuntime,
        runtimeId: tab.runtimeId,
        teamId,
        messages: toUiMessages(messages),
        baseIndex: tab.historyBaseIndex,
        locale: getAgentLocale(),
        url: urlRef.current,
        kubeContext: kubeContextRef.current ?? undefined,
        diagramId: getActiveDiagramId() ?? undefined,
        credentialAccess,
      }),
    )

  // Import a fork's copied history before sending its first new message.
  // Syncing that message first would prevent /chat from attributing it.
  const forkHistory = tab.unsaved && baseMessages.some((m) => m.role === 'user')

  // The tab shows a running turn: send at once without taking its stream. The
  // server queues the message behind that turn, or starts it if it just ended.
  // A fork's first turn may still be importing: start after that turn, never import.
  if (current.streaming && current.streamId) {
    rememberSideSend(streamId, tabId)
    setTabs((prev) =>
      prev.map((t) =>
        t.id === tabId
          ? showQueued(
              { ...t, messages: t.messages.filter((m) => m.id !== messageId) },
              { id: messageId, text, filePaths, turnKind },
            )
          : t,
      ),
    )
    void (forkImports.get(tabId) ?? Promise.resolve())
      .then(() => startTurn([...current.messages.filter((m) => m.id !== messageId), userMsg]))
      .catch((err: unknown) => {
        setTabs((prev) => prev.map((t) => (t.id === tabId ? failQueued(t, messageId, err) : t)))
      })

    return
  }

  setTabs((prev) =>
    prev.map((t) =>
      t.id === tabId
        ? {
            ...t,
            messages: nextMessages,
            streaming: true,
            connected: false,
            phase: null,
            streamId,
            streamStartedAt,
            error: null,
            agentSetupRequired: null,
            bootQuiet: false,
            autoResumeAttempts: 0,
            credentialAccess,
            promptSuggestion: null,
            // The first turn stores the session, so a fork is no longer unsaved;
            // one with copied turns stays unsaved until their import lands.
            unsaved: forkHistory ? t.unsaved : false,
          }
        : t,
    ),
  )
  if (!forkHistory) {
    syncTranscriptNow({
      ...tab,
      messages: nextMessages,
      streaming: true,
      connected: false,
      phase: null,
      streamId,
      streamStartedAt,
      error: null,
      agentSetupRequired: null,
      autoResumeAttempts: 0,
      credentialAccess,
    })
  }
  const importForkHistory = forkHistory
    ? window.api.agentSyncConversationTranscript({
        sessionId: tab.sessionId,
        agentRuntime: tab.agentRuntime,
        runtimeId: tab.runtimeId,
        teamId,
        title: tab.title,
        messages: toPersistedMessages(baseMessages),
        import: true,
      })
    : Promise.resolve()

  if (forkHistory) forkImports.set(tabId, importForkHistory)
  void importForkHistory
    .then(() => {
      if (forkHistory) {
        setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, unsaved: false } : t)))
      }

      return startTurn(nextMessages)
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err)

      trackError(
        {
          source: 'agent_stream',
          phase: 'agent_start_failed',
          message,
          streamId,
          sessionId: tab.sessionId,
        },
        err,
      )
      // The Inbox shows no transcript: the question it put back needs a reason.
      if (ctx.decisionReplyTo) toast.apiError(t('Could not send your answer'), err)
      setTabs((prev) =>
        prev.map((t) =>
          t.streamId === streamId
            ? {
                ...t,
                streaming: false,
                streamId: null,
                phase: null,
                streamStartedAt: null,
                error: message,
              }
            : t,
        ),
      )
    })
}
