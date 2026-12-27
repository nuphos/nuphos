import { useCallback, useEffect } from 'react'

import { api } from '../../../api'
import { useLocalRuntimeState } from '../../../hooks/useLocalRuntimeState'
import { useStableCallback } from '../../../hooks/useStableCallback'
import { t } from '../../../i18n/index.ts'
import { toast } from '../../ui/toast'

import { localRuntimeDevice } from './agentSignInModel'
import { dropAttachmentPaths } from './composerClipboard'
import {
  handleComposerPasteText,
  insertMediaRefs,
  insertMentionIntoEditor,
  insertTextIntoEditor,
} from './composerSerialize'
import { useComposerPaste } from './useComposerPaste'
import { useComposerRecall } from './useComposerRecall'
import { useComposerSeed } from './useComposerSeed'

import type { LocalAgentSessionInfo, LocalSessionSource } from '../../../api'
import type { ComposerSend } from './composerMentionChips'
import type { ComposerRecall } from './composerRecall'
import type { AgentPromptSeed } from './model'
import type { ComposerState } from './useComposerState'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'

export function useComposerActions(
  state: ComposerState,
  {
    readOnly,
    draftKey,
    sendBlocked = false,
    streaming,
    onSend,
    pendingSeed,
    onSeedConsumed,
    dropRegisterRef,
    recall,
    runtimeId,
  }: {
    readOnly: boolean
    draftKey?: string
    sendBlocked?: boolean
    streaming: boolean
    onSend: ComposerSend
    pendingSeed?: AgentPromptSeed | null
    onSeedConsumed?: () => void
    dropRegisterRef?: { current: ((dt: DataTransfer) => void) | null }
    recall?: ComposerRecall
    runtimeId?: string
  },
) {
  // An agent on this computer reads a folder where it is, so nothing is uploaded.
  const device = localRuntimeDevice(runtimeId)
  const machine = useLocalRuntimeState()?.machineDeviceIds
  const foldersAsPaths = Boolean(device && machine?.includes(device))

  function clearDraft() {
    state.clearEditor()
    state.setFilePaths([])
    state.setFolderPaths(new Set())
  }

  function insertMention(url: string, opts?: { appendToEnd?: boolean }) {
    const el = state.ref.current

    if (!el) return
    insertMentionIntoEditor(el, url, opts)
    state.syncEmpty()
  }

  // Stable, so the drop handler registered once still numbers new images
  // against the latest attachment list.
  const addFiles = useStableCallback((paths: string[], marker?: HTMLElement) => {
    const el = state.ref.current
    const attached = state.readFilePaths()

    state.setFilePaths((prev) => Array.from(new Set([...prev, ...paths])))
    if (el && insertMediaRefs(el, attached, paths, marker)) state.syncEmpty()
  })

  function insertText(text: string, opts?: { appendToEnd?: boolean }) {
    const el = state.ref.current

    if (!el || !text) return
    insertTextIntoEditor(el, text, opts)
    state.syncEmpty()
  }

  useComposerSeed(state, {
    readOnly,
    sendBlocked,
    streaming,
    pendingSeed,
    onSend,
    onSeedConsumed,
    clearDraft,
    insertText,
    insertMention,
  })

  const pastes = useComposerPaste(state, draftKey, readOnly, attachPaths, submit)

  const recalls = useComposerRecall(state, readOnly, recall, pastes.hasPending)

  function submit(mode?: 'queue') {
    if (readOnly || sendBlocked) return
    if (state.composingRef.current) return
    if (pastes.defer(mode)) return
    const v = state.readText().trim()
    const paths = state.readFilePaths()

    if (!v && paths.length === 0) return
    // A send that reports false refused the draft before it went anywhere, so
    // the text, its attachments and its folder chips stay for another try.
    if (!onSend(v, paths, undefined, { mode })) return
    clearDraft()
  }

  async function selectFile() {
    if (readOnly) return
    try {
      const nextPaths = await api.selectLocalFile()

      addFiles(nextPaths)
    } catch {
      toast.error(t('Could not open file picker'))
    }
  }

  function selectAttachment() {
    state.setAttachmentMenuOpen(false)
    void selectFile()
  }

  async function selectFolder() {
    // Match selectFile: attachments can be picked while a turn streams and are
    // queued for the next send — don't silently no-op when streaming.
    if (readOnly) return
    try {
      const nextPaths = await api.selectLocalFolder()

      if (nextPaths.length === 0) return
      if (foldersAsPaths) return insertText(nextPaths.join('\n'), { appendToEnd: true })
      state.setFilePaths((prev) => Array.from(new Set([...prev, ...nextPaths])))
      state.setFolderPaths((prev) => new Set([...prev, ...nextPaths]))
    } catch (err) {
      toast.apiError(t('Could not open folder picker'), err)
    }
  }

  function selectFolderAttachment() {
    state.setAttachmentMenuOpen(false)
    void selectFolder()
  }

  function attachSession(session: LocalAgentSessionInfo) {
    if (readOnly) return
    state.setAttachmentMenuOpen(false)
    state.setFilePaths((prev) => Array.from(new Set([...prev, session.path])))
  }

  const ensureLocalSessions = useCallback(
    (source: LocalSessionSource) => {
      if (state.localSessionsLoading[source]) return
      state.setLocalSessionsLoading((prev) => ({ ...prev, [source]: true }))
      state.setLocalSessionsError((prev) => ({ ...prev, [source]: undefined }))
      api
        .listLocalAgentSessions(source)
        .then((sessions) => {
          state.setLocalSessionsBySource((prev) => ({ ...prev, [source]: sessions }))
        })
        .catch((err: unknown) => {
          state.setLocalSessionsError((prev) => ({
            ...prev,
            [source]: err instanceof Error ? err.message : String(err),
          }))
        })
        .finally(() => {
          state.setLocalSessionsLoading((prev) => ({ ...prev, [source]: false }))
        })
    },
    [state],
  )

  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    const native = e.nativeEvent as globalThis.KeyboardEvent & {
      keyCode?: number
    }

    if (recalls.onKeyDown(e)) return

    // Tab drops the whole suggestion in. It is an example prompt rather than a
    // prefix of what you were typing, so there is nothing to complete word by
    // word — and only while the box is still empty, or Tab would stop being the
    // key that leaves the composer.
    if (state.canCompleteSuggestion && e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault()
      insertText(state.suggestedPrompt, { appendToEnd: true })

      return
    }
    if (
      e.key === 'Enter' &&
      !e.shiftKey &&
      !readOnly &&
      !state.composingRef.current &&
      !native.isComposing &&
      native.keyCode !== 229
    ) {
      // Enter keeps the default send behavior; the send menu offers queueing.
      e.preventDefault()
      submit()
    }
  }

  // Append attachments and mark which are directories so the chip
  // shows a folder icon + "FOLDER" type instead of "FILE". Pickers set
  // folderPaths directly; pasted/dropped paths don't know their kind, so we ask
  // the main process to stat them.
  function attachPaths(paths: string[], marker?: HTMLElement) {
    if (paths.length === 0) return
    addFiles(paths, marker)
    void api
      .attachmentDirectoryPaths(paths)
      .then((dirs) => {
        if (dirs.length === 0) return
        if (!foldersAsPaths) return state.setFolderPaths((prev) => new Set([...prev, ...dirs]))
        state.setFilePaths((prev) => prev.filter((p) => !dirs.includes(p)))
        insertText(dirs.join('\n'), { appendToEnd: true })
      })
      .catch(() => {
        // Non-fatal — the attachment is still usable, just labeled as a file.
      })
  }

  // Publish an "attach these dropped files" handler so the panel-level drop zone
  // can route a drop here. A drop's DataTransfer is the same shape as
  // a paste's, so we reuse saveClipboardFiles — local Finder drops carry a
  // path; anything else saves via bytes. Every attachment uploads through the
  // transfer store at send time. null while read-only so the panel no-ops.
  useEffect(() => {
    if (!dropRegisterRef) return
    const handler = readOnly
      ? null
      : (dt: DataTransfer) => {
          void dropAttachmentPaths(dt)
            .then(attachPaths)
            .catch((err: unknown) => {
              toast.apiError(t('Could not attach files'), err)
            })
        }

    dropRegisterRef.current = handler

    return () => {
      if (dropRegisterRef.current === handler) dropRegisterRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dropRegisterRef, readOnly, foldersAsPaths])

  function onPaste(e: React.ClipboardEvent<HTMLDivElement>) {
    if (readOnly) {
      e.preventDefault()

      return
    }
    if (
      e.clipboardData.files.length > 0 ||
      Array.from(e.clipboardData.items).some((item) => item.kind === 'file')
    ) {
      e.preventDefault()
      pastes.paste(e.clipboardData)

      return
    }

    const raw = e.clipboardData.getData('text/plain')

    if (!raw) return
    e.preventDefault()
    if (state.ref.current) handleComposerPasteText(state.ref.current, raw, insertMention)
    state.syncEmpty()
  }

  return {
    pastes,
    submit,
    selectAttachment,
    folderMenu: { foldersAsPaths, onSelectFolderAttachment: selectFolderAttachment },
    attachSession,
    ensureLocalSessions,
    onKeyDown,
    onPaste,
  }
}
