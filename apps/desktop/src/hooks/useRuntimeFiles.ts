import { useEffect, useState } from 'react'

import { parseAtlasError } from '../api/errors.ts'
import { api } from '../api.ts'
import { botOfChannel } from '../components/channels/botChats.ts'
import { toast } from '../components/ui/toast.ts'
import { t } from '../i18n/index.ts'
import { runtimeFilePreview, runtimeFilePreviewFromBytes } from '../lib/runtimeFileLink.ts'

import {
  isThisComputerError,
  mediaKind,
  readFile,
  shownSource,
  tooLargeError,
  transferMedia,
  transferPreviewBytes,
} from './runtimeFileTransport.ts'

import type {
  RuntimeFileSource as Source,
  RuntimeFileTransfer as Transfer,
  RuntimeMediaKind as MediaKind,
} from './runtimeFileTransport.ts'

type Directory = { entries: { name: string; kind: 'directory' | 'file' }[]; truncated: boolean }
type Result = {
  source: Source | null
  directory: Directory | null
  preview: ReturnType<typeof runtimeFilePreview>
  loading: boolean
  /** Played or rendered from the transfer store; saved from there too. */
  media?: { kind: MediaKind; url: string; transfer: Transfer }
  /** Transfer created for a >750 KiB preview; reused if the user clicks Download. */
  transfer?: Transfer
  /** Over the preview limit and not media: offered as a download instead. */
  tooLarge?: boolean
  /** Over the transfer store's limit as well: nothing to offer. */
  overLimit?: boolean
  error?: string
  errorCode?: string
}

export function useRuntimeFiles(
  teamId: string,
  conversationId: string | null | undefined,
  isActive: boolean,
  refreshKey: number,
  filePath?: string,
) {
  // A workspace tab spells "no file linked" as an empty filter, which a default
  // parameter would not replace; the pane opens at the workspace root instead.
  const linked = filePath || '/workspace/'
  const slash = linked.lastIndexOf('/')
  const [path, setPath] = useState(linked.slice(0, slash))
  const [fileName, setFileName] = useState(linked.slice(slash + 1))
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<Result>({
    source: null,
    directory: null,
    preview: null,
    loading: true,
  })

  useEffect(() => {
    if (!isActive || !conversationId) return
    const id = conversationId
    let cancelled = false
    // A PDF is held as a blob URL; let it go with the preview.
    let blob: string | undefined

    async function load() {
      // Every load asks where the files are now: a Bot moved to another computer is read there.
      let target: Source | null = null

      setResult((prev) => ({ source: prev.source, directory: null, preview: null, loading: true }))
      try {
        const chat = await api.agentGetConversation(id, teamId, { tail: 1 })
        const bot = botOfChannel(chat) // A Bot's chat has no computer; the Bot's session does.
        const conversation = bot ? await api.agentGetConversation(bot, teamId, { tail: 1 }) : chat

        if (cancelled) return
        if (!conversation.runtimeId) {
          toast.error(
            t('No runtime selected'),
            t('Select a runtime for this task, then refresh Files.'),
          )
          setResult({ source: null, directory: null, preview: null, loading: false })

          return
        }
        target = {
          teamId,
          sessionId: bot ?? id,
          runtimeId: conversation.runtimeId,
          label: conversation.runtimeLabel || 'Runtime',
        }
        // Exactly one request owns the visible pane.
        if (fileName) {
          const fullPath = `${path}/${fileName}`
          const kind = mediaKind(fileName)
          // Small files and local files <=5 MiB come inline; larger remote files use file transfer.
          const inline =
            kind && kind !== 'image'
              ? null
              : await readFile(target, fullPath, linked).catch((error: unknown) => {
                  if (!tooLargeError(error)) throw error
                  if (kind || !isThisComputerError(error)) return null
                  throw error
                })

          if (cancelled) return
          if (inline) {
            const preview = runtimeFilePreview(inline.file)

            if (!preview)
              toast.error(t('Preview unavailable'), t('This file format cannot be previewed.'))
            setResult({ source: inline.shown, directory: null, preview, loading: false })
          } else if (kind) {
            const media = await transferMedia(target, fullPath, kind, linked)

            // The load owns a PDF's blob URL; one that lands after cleanup is let go here.
            if (cancelled) {
              if (kind === 'pdf') URL.revokeObjectURL(media.url)

              return
            }
            if (kind === 'pdf') blob = media.url
            const shown = shownSource(
              target,
              'origin' in media.transfer ? media.transfer.origin : undefined,
            )

            setResult({ source: shown, directory: null, preview: null, loading: false, media })
          } else {
            const transferred = await transferPreviewBytes(target, fullPath, linked)

            if (cancelled) return
            const preview = transferred.bytes
              ? runtimeFilePreviewFromBytes(transferred.bytes, undefined, fileName)
              : null

            if (!preview)
              toast.error(t('Preview unavailable'), t('This file format cannot be previewed.'))
            setResult({
              source: transferred.shown,
              directory: null,
              preview,
              transfer: transferred.transfer,
              loading: false,
            })
          }
        } else {
          const directory = await api.atlasListRuntimeFiles(
            target.teamId,
            target.runtimeId,
            target.sessionId,
            path,
          )

          if (!cancelled) setResult({ source: target, directory, preview: null, loading: false })
        }
      } catch (error) {
        if (cancelled) return
        const tooLarge = tooLargeError(error)
        const failure = parseAtlasError(error)
        const local = isThisComputerError(error)
        // Media reached the transfer store, which refused it too.
        const overLimit = tooLarge && Boolean(mediaKind(fileName))

        setResult({
          source: local && target ? { ...target, label: t('This computer'), local: true } : target,
          directory: null,
          preview: null,
          loading: false,
          tooLarge: tooLarge && !overLimit,
          overLimit,
          error: tooLarge
            ? undefined
            : failure.code
              ? failure.message
              : t('This file could not be previewed.'),
          errorCode: failure.code,
        })
      }
    }

    void load()

    return () => {
      cancelled = true
      if (blob) URL.revokeObjectURL(blob)
    }
  }, [teamId, conversationId, isActive, path, fileName, linked, refreshKey, retry])

  function navigate(nextPath: string) {
    setFileName('')
    setPath(nextPath)
  }

  async function download() {
    const target = result.source

    if (!target) return
    try {
      const file =
        result.media?.transfer ??
        result.transfer ??
        (await (
          linked === `${path}/${fileName}`
            ? api.atlasTransferLinkedFile
            : api.atlasTransferRuntimeFile
        )(target.teamId, target.runtimeId, target.sessionId, `${path}/${fileName}`))
      const saved = await api.fileTransferDownloadOne({
        teamId: target.teamId,
        groupId: file.groupId,
        fileId: file.fileId,
        fileName: file.fileName,
      })

      if (saved.saved && saved.path) {
        const savedPath = saved.path

        toast.success(t('Saved'), file.fileName, {
          action: {
            label: t('Open in folder'),
            onClick: () => void api.fileTransferRevealInFolder(savedPath),
          },
        })
      }
    } catch (error) {
      toast.apiError(t('Download failed'), error)
    }
  }

  async function openInBrowser() {
    const target = result.source

    if (!target) return
    try {
      await api.atlasOpenHtmlFile(
        Boolean(target.local),
        target.teamId,
        target.runtimeId,
        target.sessionId,
        `${path}/${fileName}`,
      )
    } catch (error) {
      toast.apiError(t('Could not open in browser'), error)
    }
  }

  return {
    ...result,
    path,
    fileName,
    download,
    openInBrowser,
    navigate,
    openFile: setFileName,
    refresh: () => setRetry((value) => value + 1),
  }
}
