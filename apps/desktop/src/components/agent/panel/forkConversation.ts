import { api } from '../../../api.ts'
import { t } from '../../../i18n/index.ts'
import { toast } from '../../ui/toast.ts'

import { finalizeIncompleteTools } from './clientTools.ts'
import { EMPTY_CREDENTIAL_ACCESS } from './constants.ts'
import {
  credentialOptionsCount,
  credentialSelectionSignature,
  defaultCredentialAccess,
  normalizeCredentialAccess,
} from './credentialAccess.ts'
import { callersRuntime } from './forkRuntime.ts'
import { fromPersistedMessages } from './persistence.ts'
import { canStopTurn } from './queuedAutoSend.ts'
import { INTERRUPTED_TOOL_MESSAGE, uid } from './stall.ts'
import { announceTimelineChange } from './timelineEvents.ts'
import { toPersistedMessages } from './toUiMessages.ts'

import type { PanelCtx } from './ctx'
import type { NewTaskRuntime } from './forkRuntime'
import type { Tab } from './model'
import type { AgentConversationDetail } from '../../../api'
import type { PermissionMode } from '../../../lib/permissionMode'

export type EditResend = { tabId: string; text: string; sourceSessionId: string }

export type ForkConversationCtx = Pick<
  PanelCtx,
  | 'bypassBySession'
  | 'credentialAccessRef'
  | 'credentialOptions'
  | 'defaultPermissionMode'
  | 'lastCredentialSyncedRef'
  | 'openGenerationRef'
  | 'setActiveId'
  | 'setBypassBySession'
  | 'setOpeningConversation'
  | 'setTabs'
  | 'tabsRef'
  | 'teamId'
> & {
  editResendRef: { current: EditResend | null }
  newTaskRuntime: () => NewTaskRuntime
}

/** Keep the source folder only when the caller owns it and keeps that runtime. */
function inheritedWorkspace(
  detail: Pick<AgentConversationDetail, 'isOwner' | 'runtimeId' | 'workspace'>,
): { kind: 'folder'; path: string } | undefined {
  if (detail.isOwner === false) return undefined
  if (!detail.runtimeId || detail.workspace?.kind !== 'folder') return undefined
  if (detail.workspace.runtimeId !== detail.runtimeId) return undefined

  return { kind: 'folder', path: detail.workspace.path }
}

/** Load source detail, fetching bypass in parallel when not cached locally. */
async function readForkSource(
  sourceSessionId: string,
  teamId: string | undefined,
  bypassBySession: Record<string, boolean> | undefined,
): Promise<{ detail: AgentConversationDetail; sourceBypass: boolean | null | undefined }> {
  if (bypassBySession && Object.hasOwn(bypassBySession, sourceSessionId)) {
    const detail = await api.agentGetConversation(sourceSessionId, teamId)

    return { detail, sourceBypass: bypassBySession[sourceSessionId] }
  }
  const [detail, sourceBypass] = await Promise.all([
    api.agentGetConversation(sourceSessionId, teamId),
    api.agentGetAutoModeBypass(sourceSessionId).then(
      ({ bypass }) => bypass,
      () => null,
    ),
  ])

  return { detail, sourceBypass }
}

/** The source's mode when it is the caller's own; otherwise the one their new task starts in. */
function forkPermissionMode(
  detail: Pick<AgentConversationDetail, 'isOwner'>,
  sourceBypass: boolean | null | undefined,
  defaultPermissionMode: PermissionMode,
): PermissionMode | undefined {
  if (detail.isOwner === false) return defaultPermissionMode
  if (typeof sourceBypass !== 'boolean') return undefined

  return sourceBypass ? 'bypass' : 'auto'
}

type ForkRuntime = Pick<Tab, 'agentRuntime' | 'runtimeId' | 'runtimeLabel'>

/** The source's runtime when it is the caller's own; otherwise the one their new task starts on. */
async function forkRuntime(
  detail: AgentConversationDetail,
  newTaskRuntime: () => NewTaskRuntime,
): Promise<ForkRuntime | { refusal: string }> {
  if (detail.isOwner !== false) {
    return {
      agentRuntime: detail.agentRuntime,
      runtimeId: detail.runtimeId,
      runtimeLabel: detail.runtimeLabel,
    }
  }
  const own = await callersRuntime(newTaskRuntime)

  if ('refusal' in own) return own

  return {
    agentRuntime: own.runtime.provider,
    runtimeId: own.runtime.id,
    runtimeLabel: own.runtime.label,
  }
}

function buildForkTab(
  detail: AgentConversationDetail,
  messages: Tab['messages'],
  credentialOptions: PanelCtx['credentialOptions'],
  runtime: ForkRuntime,
): Tab {
  return {
    id: uid(),
    sessionId: uid(),
    title: detail.title,
    messages,
    streaming: false,
    connected: true,
    phase: null,
    streamId: null,
    streamStartedAt: null,
    error: null,
    autoResumeAttempts: 0,
    // Source credentials may belong to someone else; use the caller's defaults.
    credentialAccess: normalizeCredentialAccess(
      credentialOptionsCount(credentialOptions) > 0
        ? defaultCredentialAccess(credentialOptions)
        : EMPTY_CREDENTIAL_ACCESS,
    ),
    readOnly: false,
    ...runtime,
    slackThread: null,
    unsaved: false,
  }
}

/**
 * An edit replaces the source's running turn, so stop that turn the way Stop
 * does before the fork runs. A failed stop leaves the edit unsent, not two runs.
 */
async function stoppedForEdit(
  source: Tab | undefined,
  teamId: string | undefined,
): Promise<boolean> {
  if (!source || !canStopTurn(source)) return true
  try {
    await api.agentCancelRuntime(source.sessionId, teamId)

    return true
  } catch (err) {
    toast.apiError(t('Could not send the stop request'), err)

    return false
  }
}

// Store a new owned copy before opening it. Edits copy only the earlier
// history, then send the replacement; ordinary forks link back from the source.
export async function runForkConversation(
  ctx: ForkConversationCtx,
  sourceSessionId: string,
  edit?: { messageId: string; text: string },
) {
  const {
    bypassBySession,
    credentialAccessRef,
    credentialOptions,
    defaultPermissionMode,
    editResendRef,
    lastCredentialSyncedRef,
    newTaskRuntime,
    openGenerationRef,
    setActiveId,
    setBypassBySession,
    setOpeningConversation,
    setTabs,
    tabsRef,
    teamId,
  } = ctx
  const generation = ++openGenerationRef.current

  editResendRef.current = null
  setOpeningConversation({ sessionId: sourceSessionId, title: t('Forking…') })
  try {
    const { detail, sourceBypass } = await readForkSource(sourceSessionId, teamId, bypassBySession)
    const runtime = await forkRuntime(detail, newTaskRuntime)

    if (openGenerationRef.current !== generation) {
      setOpeningConversation((cur) => (cur?.sessionId === sourceSessionId ? null : cur))

      return
    }
    if ('refusal' in runtime) {
      setOpeningConversation(null)
      toast.error(t('Could not fork'), runtime.refusal)

      return
    }
    const transcript = finalizeIncompleteTools(
      fromPersistedMessages(detail.messages),
      INTERRUPTED_TOOL_MESSAGE,
    )
    const cut = edit ? transcript.findIndex((m) => m.id === edit.messageId) : -1

    if (edit && cut < 0) {
      setOpeningConversation(null)
      toast.error(t('Could not edit message'), t('That message is no longer in this task.'))

      return
    }
    // Nothing may still refuse or replace this edit once the source's turn is stopped.
    if (edit) {
      const source = tabsRef.current.find((tab) => tab.sessionId === sourceSessionId)
      const stopped = await stoppedForEdit(source, teamId)

      if (!stopped || openGenerationRef.current !== generation) {
        setOpeningConversation((cur) => (cur?.sessionId === sourceSessionId ? null : cur))

        return
      }
    }
    const messages = edit ? transcript.slice(0, cut) : transcript
    const workspace = inheritedWorkspace(detail)
    const permissionMode = forkPermissionMode(detail, sourceBypass, defaultPermissionMode)
    const tab = buildForkTab(detail, messages, credentialOptions, runtime)

    await api.agentSyncConversationTranscript({
      sessionId: tab.sessionId,
      agentRuntime: tab.agentRuntime,
      runtimeId: tab.runtimeId,
      teamId,
      title: tab.title,
      messages: toPersistedMessages(messages),
      workspace,
      permissionMode,
      import: true,
    })
    if (!edit) {
      try {
        await api.agentRecordFork(sourceSessionId, tab.sessionId, teamId)
        announceTimelineChange(sourceSessionId)
      } catch (err) {
        toast.apiError(t('Could not link the fork to its source'), err)
      }
    }
    if (openGenerationRef.current !== generation) return

    credentialAccessRef.current.set(tab.sessionId, tab.credentialAccess)
    lastCredentialSyncedRef.current.set(
      tab.sessionId,
      credentialSelectionSignature(tab.credentialAccess),
    )
    if (permissionMode !== undefined) {
      setBypassBySession((prev) => ({ ...prev, [tab.sessionId]: permissionMode === 'bypass' }))
    }
    if (edit) editResendRef.current = { tabId: tab.id, text: edit.text, sourceSessionId }
    setTabs([tab])
    setActiveId(tab.id)
    setOpeningConversation(null)
  } catch (err) {
    if (openGenerationRef.current !== generation) {
      setOpeningConversation((cur) => (cur?.sessionId === sourceSessionId ? null : cur))

      return
    }
    setOpeningConversation(null)
    toast.apiError(t('Could not fork'), err)
  }
}
