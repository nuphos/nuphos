import { getActiveDiagramId } from '../../../architecture/activeDiagram.ts'
import { t } from '../../../i18n/index.ts'
import { track, trackError } from '../../../lib/analytics.ts'
import { takeNextTaskWorkspace } from '../../../lib/taskProjects.ts'
import { toast } from '../../ui/toast.ts'

import { credentialSelectionSignature } from './credentialAccess.ts'
import { newConversationCredentialAccessForRequest } from './credentialRequest.ts'
import { optimisticSenderMetadata } from './optimisticSender.ts'
import { rememberDispatchedDraft } from './queuedAutoSend.ts'
import { markMessageSent } from './sentMessageMotion.ts'
import { retainOpenedTabs } from './sessionContinuity.ts'
import { newAgentStreamId, uid } from './stall.ts'
import { getAgentLocale } from './textUtils.ts'
import { toUiMessages } from './toUiMessages.ts'

import type { PanelCtx } from './ctx'
import type { Message, Tab } from './model'
import type { TransferUploadPart } from './parts'

export type StartChatCtx = Pick<
  PanelCtx,
  | 'currentUser'
  | 'credentialAccessRef'
  | 'defaultPermissionMode'
  | 'kubeContextRef'
  | 'lastCredentialSyncedRef'
  | 'newConversationRuntime'
  | 'newConversationSessionConfig'
  | 'newConversationCredentialAccess'
  | 'setActiveId'
  | 'setBypassBySession'
  | 'setTabs'
  | 'syncTranscriptNow'
  | 'teamId'
  | 'uploadingTabsRef'
  | 'urlRef'
  | 'onOpenAgentSettings'
>

export function runStartChatWith(
  ctx: StartChatCtx,
  prompt: string,
  initialMessage?: Message,
  // When the first message carries attachments, hold the agent
  // until the upload finalizes: the chat opens immediately with a loading
  // card, then `run` resolves the upload part and the stream starts.
  deferredUpload?: {
    filePaths: string[]
    run: () => Promise<TransferUploadPart>
  },
): boolean {
  const {
    currentUser,
    credentialAccessRef,
    defaultPermissionMode,
    kubeContextRef,
    lastCredentialSyncedRef,
    newConversationRuntime,
    newConversationSessionConfig,
    newConversationCredentialAccess,
    setActiveId,
    setBypassBySession,
    setTabs,
    syncTranscriptNow,
    teamId,
    uploadingTabsRef,
    urlRef,
    onOpenAgentSettings,
  } = ctx

  if (newConversationRuntime?.status !== 'active') {
    toast.error(
      t('Choose an available runtime'),
      t('Connect or enable a runtime in Settings → Computers.'),
      onOpenAgentSettings
        ? { action: { label: t('Runtime settings'), onClick: onOpenAgentSettings } }
        : undefined,
    )

    // Refused: no conversation was opened, so the draft stays with the caller.
    return false
  }
  const id = uid()
  const sessionId = uid()
  const workspace = takeNextTaskWorkspace(teamId, newConversationRuntime)

  // Preserve the selected mode immediately. Transcript sync can create the
  // conversation before /chat initializes its permissions, so the permissions
  // hook waits for the first turn to settle before reconciling with the server.
  setBypassBySession((prev) => ({
    ...prev,
    [sessionId]: defaultPermissionMode === 'bypass',
  }))
  track('agent_chat_started', {
    prompt_length: prompt.length,
    has_initial_message: Boolean(initialMessage),
    // Which mode the user chose to open this conversation in. Bypass is a
    // deliberate, standing hand-over of confirmation, so its share of new
    // conversations reads as trust depth per team.
    permission_mode: defaultPermissionMode,
  })
  const title = prompt.length > 32 ? `${prompt.slice(0, 32)}…` : prompt
  const createdAt = Date.now()
  const userMsg: Message = initialMessage ?? {
    id: uid(),
    role: 'user',
    parts: [{ type: 'text', text: prompt }],
    createdAt,
    metadata: optimisticSenderMetadata(currentUser, createdAt),
  }

  if (!initialMessage) markMessageSent(userMsg.id)
  // Kept if it is refused. Not under its stream id, which would let Esc take it back.
  rememberDispatchedDraft(userMsg.id, {
    id: userMsg.id,
    text: userMsg.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''),
    filePaths: deferredUpload?.filePaths ?? [],
    turnKind: userMsg.turnKind,
  })
  const streamId = newAgentStreamId()
  const streamStartedAt = Date.now()
  const credentialAccess = newConversationCredentialAccess
  const credentialAccessForRequest = newConversationCredentialAccessForRequest(credentialAccess)
  const initial: Tab = {
    id,
    sessionId,
    agentRuntime: newConversationRuntime.provider,
    runtimeId: newConversationRuntime.id,
    runtimeLabel: newConversationRuntime.label,
    title,
    messages: [userMsg],
    // While the attachment uploads the turn isn't streaming yet — the loading
    // card conveys progress and the stream starts once the upload resolves.
    streaming: !deferredUpload,
    connected: false,
    phase: null,
    streamId: deferredUpload ? null : streamId,
    streamStartedAt: deferredUpload ? null : streamStartedAt,
    error: null,
    autoResumeAttempts: 0,
    credentialAccess,
    readOnly: false,
    slackThread: null,
  }

  credentialAccessRef.current.set(sessionId, initial.credentialAccess)
  lastCredentialSyncedRef.current.set(
    sessionId,
    credentialSelectionSignature(initial.credentialAccess),
  )
  setTabs((prev) => [...retainOpenedTabs(prev, uploadingTabsRef.current), initial])
  setActiveId(id)
  syncTranscriptNow(initial)

  const launch = (messages: Message[], sId: string) => {
    void window.api
      .agentStart({
        streamId: sId,
        sessionId,
        teamId,
        messages: toUiMessages(messages),
        locale: getAgentLocale(),
        url: urlRef.current,
        kubeContext: kubeContextRef.current ?? undefined,
        diagramId: getActiveDiagramId() ?? undefined,
        credentialAccess: credentialAccessForRequest,
        // Only here: this call is what creates the conversation, and the
        // backend initializes it once on the first turn. Later turns must not
        // resend it, or changing the mode mid-conversation would be undone
        // by the next message.
        permissionMode: defaultPermissionMode,
        agentRuntime: newConversationRuntime.provider,
        runtimeId: newConversationRuntime.id,
        workspace,
        ...(Object.keys(newConversationSessionConfig).length
          ? { initialSessionConfig: newConversationSessionConfig }
          : {}),
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err)

        trackError(
          {
            source: 'agent_stream',
            phase: 'agent_start_failed',
            message,
            streamId: sId,
            sessionId,
          },
          err,
        )
        setTabs((prev) =>
          prev.map((t) =>
            t.streamId === sId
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

  if (deferredUpload) {
    uploadingTabsRef.current.add(id)
    deferredUpload
      .run()
      .then((uploadPart) => {
        uploadingTabsRef.current.delete(id)
        const patched: Message = {
          ...userMsg,
          parts: userMsg.parts.map((p) => (p.type === 'transfer-upload' ? uploadPart : p)),
        }
        const nextStreamId = uid()
        const nextStartedAt = Date.now()

        setTabs((prev) =>
          prev.map((t) =>
            t.id === id
              ? {
                  ...t,
                  messages: [patched],
                  streaming: true,
                  connected: false,
                  phase: null,
                  streamId: nextStreamId,
                  streamStartedAt: nextStartedAt,
                  error: null,
                }
              : t,
          ),
        )
        syncTranscriptNow({
          ...initial,
          messages: [patched],
          streaming: true,
          streamId: nextStreamId,
          streamStartedAt: nextStartedAt,
        })
        launch([patched], nextStreamId)
      })
      .catch((err: unknown) => {
        uploadingTabsRef.current.delete(id)
        const patched: Message = {
          ...userMsg,
          parts: userMsg.parts.map((p) =>
            p.type === 'transfer-upload'
              ? {
                  ...p,
                  status: 'error' as const,
                  files: p.files.map((f) => ({ ...f, status: 'failed' })),
                }
              : p,
          ),
        }

        setTabs((prev) =>
          prev.map((t) =>
            t.id === id
              ? {
                  ...t,
                  messages: [patched],
                  streaming: false,
                  streamId: null,
                  streamStartedAt: null,
                }
              : t,
          ),
        )
        // Persist the failed card so reopening the conversation doesn't show a
        // stale "uploading" state (the optimistic card was already synced).
        syncTranscriptNow({
          ...initial,
          messages: [patched],
          streaming: false,
          streamId: null,
          streamStartedAt: null,
        })
        toast.apiError(t('Upload failed'), err)
      })

    // The chat is open with the user's message; the upload reports its own
    // failure on the card, so the draft is no longer the composer's.
    return true
  }

  launch([userMsg], streamId)

  // The conversation opened and holds `userMsg`: the draft has been taken.
  return true
}
