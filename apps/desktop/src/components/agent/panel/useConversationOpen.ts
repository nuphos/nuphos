import { useCallback, useEffect, useRef } from 'react'

import { api } from '../../../api.ts'

import { forkImport } from './dispatchTurn.ts'
import { runForkConversation, stoppedForEdit } from './forkConversation.ts'
import { afterForkStored } from './forkStored.ts'
import { runLoadEarlierMessages } from './loadEarlierMessages.ts'
import { runOpenConversation } from './openConversation.ts'

import type { PanelCtx } from './ctx'
import type { EditResend } from './forkConversation'

type Acc = Pick<
  PanelCtx,
  | 'bypassBySession'
  | 'credentialAccessRef'
  | 'credentialOptions'
  | 'dispatchTurn'
  | 'history'
  | 'kubeContextRef'
  | 'lastCredentialSyncedRef'
  | 'lastSyncedRef'
  | 'newConversationRuntime'
  | 'onForkConsumed'
  | 'pendingForkSessionId'
  | 'pendingOpenRef'
  | 'runtimeInstancesError'
  | 'runtimeInstancesLoading'
  | 'setActiveId'
  | 'setBypassBySession'
  | 'setOpeningConversation'
  | 'setTabs'
  | 'tabs'
  | 'tabsRef'
  | 'teamId'
  | 'urlRef'
  | 'uploadingTabsRef'
>

export function useConversationOpen(acc: Acc) {
  const {
    bypassBySession,
    credentialAccessRef,
    credentialOptions,
    dispatchTurn,
    history,
    kubeContextRef,
    lastCredentialSyncedRef,
    lastSyncedRef,
    newConversationRuntime,
    onForkConsumed,
    pendingForkSessionId,
    pendingOpenRef,
    runtimeInstancesError,
    runtimeInstancesLoading,
    setActiveId,
    setBypassBySession,
    setOpeningConversation,
    setTabs,
    tabs,
    tabsRef,
    teamId,
    urlRef,
    uploadingTabsRef,
  } = acc

  // A newer open or fork invalidates slower responses.
  const openGenerationRef = useRef(0)

  /** Release the in-flight marker, unless a newer open already claimed it. */
  const clearPendingOpen = useCallback((sessionId: string) => {
    if (pendingOpenRef.current === sessionId) pendingOpenRef.current = null
  }, [])

  // Only an audit-forced read-only state may be restored to writable.
  const setTabAuditReadOnly = useCallback((sessionId: string, next: boolean) => {
    const target = tabsRef.current.find((t) => t.sessionId === sessionId)

    if (!target) return
    if (next && !target.readOnly) {
      // The in-place flip is itself an "open": a slower in-flight open must
      // not land a writable tab over it.
      openGenerationRef.current += 1
      setTabs((prev) =>
        prev.map((t) =>
          t.id === target.id ? { ...t, readOnly: true, auditForcedReadOnly: true } : t,
        ),
      )
    } else if (!next && target.auditForcedReadOnly) {
      setTabs((prev) =>
        prev.map((t) =>
          t.id === target.id ? { ...t, readOnly: false, auditForcedReadOnly: undefined } : t,
        ),
      )
    }
  }, [])
  const openConversation = useCallback(
    (sessionId: string, titleHint?: string, opts?: { forceReadOnly?: boolean }) =>
      runOpenConversation(
        {
          tabsRef,
          openGenerationRef,
          clearPendingOpen,
          setOpeningConversation,
          setTabAuditReadOnly,
          setActiveId,
          pendingOpenRef,
          history,
          teamId,
          credentialOptions,
          lastSyncedRef,
          credentialAccessRef,
          lastCredentialSyncedRef,
          setTabs,
          urlRef,
          kubeContextRef,
          uploadingTabsRef,
        },
        sessionId,
        titleHint,
        opts,
      ),
    [
      tabsRef,
      clearPendingOpen,
      setOpeningConversation,
      setTabAuditReadOnly,
      setActiveId,
      pendingOpenRef,
      history,
      teamId,
      credentialOptions,
      lastSyncedRef,
      credentialAccessRef,
      lastCredentialSyncedRef,
      setTabs,
      urlRef,
      kubeContextRef,
    ],
  )

  const loadEarlierMessages = useCallback(
    (tabId: string) => runLoadEarlierMessages({ setTabs, tabsRef, teamId }, tabId),
    [teamId],
  )

  // An edited message waits here until its fork is committed: dispatchTurn
  // reads the tab back from tabsRef, which only updates after the render.
  const editResendRef = useRef<EditResend | null>(null)

  useEffect(() => {
    const pending = editResendRef.current
    const fork = pending && tabs.find((tab) => tab.id === pending.tabId)

    if (!pending || !fork) return
    editResendRef.current = null
    // Once the server has the fork, the original links to it: the edit ran there.
    void dispatchTurn(pending.tabId, pending.text, [])
      .then(() =>
        afterForkStored(forkImport(pending.tabId), () =>
          api.agentRecordEditFork(pending.sourceSessionId, fork.sessionId, teamId),
        ),
      )
      .catch((err: unknown) => {
        console.warn('[edit] could not link the original agent to its fork', err)
      })
  }, [tabs, dispatchTurn, teamId])

  // Read when the fork needs it: the team's runtimes may load after it was asked for.
  const newTaskRuntime = { newConversationRuntime, runtimeInstancesError, runtimeInstancesLoading }
  const newTaskRuntimeRef = useRef(newTaskRuntime)

  useEffect(() => {
    newTaskRuntimeRef.current = newTaskRuntime
  })

  const forkConversation = useCallback(
    async (sourceSessionId: string, edit?: { messageId: string; text: string }) => {
      const source = tabsRef.current.find((tab) => tab.sessionId === sourceSessionId)

      if (edit && !(await stoppedForEdit(source, teamId, () => newTaskRuntimeRef.current))) return
      await runForkConversation(
        {
          bypassBySession,
          credentialAccessRef,
          credentialOptions,
          editResendRef,
          lastCredentialSyncedRef,
          newTaskRuntime: () => newTaskRuntimeRef.current,
          openGenerationRef,
          setActiveId,
          setBypassBySession,
          setOpeningConversation,
          setTabs,
          teamId,
        },
        sourceSessionId,
        edit,
      )
    },
    [
      bypassBySession,
      credentialAccessRef,
      credentialOptions,
      lastCredentialSyncedRef,
      setActiveId,
      setBypassBySession,
      setOpeningConversation,
      setTabs,
      tabsRef,
      teamId,
    ],
  )

  // Consume each parent request once, including under Strict Mode.
  const consumedForkRef = useRef<string | null>(null)

  useEffect(() => {
    // Clearing the request allows the same source to be forked again.
    if (!pendingForkSessionId) {
      consumedForkRef.current = null

      return
    }
    if (consumedForkRef.current === pendingForkSessionId) return
    consumedForkRef.current = pendingForkSessionId
    void forkConversation(pendingForkSessionId)
    onForkConsumed?.()
  }, [pendingForkSessionId, forkConversation, onForkConsumed])

  return {
    openGenerationRef,
    clearPendingOpen,
    setTabAuditReadOnly,
    openConversation,
    loadEarlierMessages,
    forkConversation,
  }
}
