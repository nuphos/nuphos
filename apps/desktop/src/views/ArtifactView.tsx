import { AppWindow, ChartColumn, FileCode2, FileText, Image, Shapes } from 'lucide-react'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'

import { PageMeta } from '../app/pageMeta'
import { api } from '../api'
import { AddToDesignDialog } from '../components/agent/artifacts/AddToDesignDialog'
import { saveToBoards } from '../components/agent/artifacts/artifactActions'
import { ArtifactFrame } from '../components/agent/artifacts/ArtifactFrame'
import { artifactSourceLanguage, fencedSource } from '../components/agent/artifacts/artifactPayload'
import { svgDataUrl } from '../components/agent/artifacts/artifactSandbox'
import { ArtifactToolbar } from '../components/agent/artifacts/ArtifactToolbar'
import { FilePreviewFrame } from '../components/agent/artifacts/FilePreviewFrame'
import { ARTIFACT_DOCUMENT_TYPE } from '../components/agent/artifacts/artifactTypography'
import { toolbarDensity } from '../components/agent/artifacts/toolbarDensity'
import {
  useArtifactLine,
  usePickedArtifactVersion,
} from '../components/agent/artifacts/useSessionArtifacts'
import { tryParseChartPayload } from '../components/agent/chartPayload'
import { MessageResponse } from '../components/agent/MessageResponse'
import { agentArtifactUrl } from '../components/agent/sessionUrl'
import { ChartPlot } from '../components/ChartPlot'
import { EmptyState } from '../components/EmptyState'
import { useTeamRole } from '../hooks/useTeamRole'
import { useWorkspaceTab } from '../hooks/useWorkspaceTab'
import { t } from '../i18n'
import {
  isFilePreviewId,
  readDocxPreview,
  readFilePreview,
  readPdfPreview,
  readSpreadsheetPreview,
  subscribeFilePreviews,
} from '../lib/filePreviews'
import { ARTIFACT_PAGE, pickArtifactVersion } from '../lib/sessionArtifacts'

import { DocxView } from './DocxView'
import { PdfView } from './PdfView'
import { SpreadsheetView } from './SpreadsheetView'

import type { ArtifactKind, ArtifactVersion } from '../components/agent/artifacts/artifactPayload'
import type { ArtifactViewMode } from '../components/agent/artifacts/ArtifactToolbar'
import type { LucideIcon } from 'lucide-react'

const KIND_ICONS: Record<ArtifactKind, LucideIcon> = {
  html: AppWindow,
  markdown: FileText,
  svg: Image,
  code: FileCode2,
  chart: ChartColumn,
}

const MAX_ERRORS = 5

/** Errors a version's page reported, by version number (see sessionArtifacts on call ids). */
type FrameErrors = { version: number; messages: string[] }

/** An artifact the agent showed in this tab's chat, in the dock beside it. */
export function ArtifactView({
  teamId,
  artifactId,
  onAskAgent,
  onOpenDesign,
}: {
  teamId: string
  artifactId: string
  onAskAgent: (prompt: string) => void
  /** Open a design this page was just added to. */
  onOpenDesign?: (designId: string) => void
}) {
  const { conversationId, isActive } = useWorkspaceTab()
  const sessionLine = useArtifactLine(conversationId, artifactId)
  // An HTML or Markdown file opened from its card is held apart from the chat's artifacts.
  const file = useSyncExternalStore(subscribeFilePreviews, () => readFilePreview(artifactId))
  const spreadsheet = useSyncExternalStore(subscribeFilePreviews, () =>
    readSpreadsheetPreview(artifactId),
  )
  const docx = useSyncExternalStore(subscribeFilePreviews, () => readDocxPreview(artifactId))
  const pdf = useSyncExternalStore(subscribeFilePreviews, () => readPdfPreview(artifactId))
  const line = useMemo(() => (file ? [file] : sessionLine), [file, sessionLine])
  const picked = usePickedArtifactVersion(conversationId, artifactId)
  const current = line.find((entry) => entry.version === picked) ?? line.at(-1)
  const [view, setView] = useState<ArtifactViewMode>('preview')
  const link =
    current && conversationId && !file
      ? agentArtifactUrl(teamId, conversationId, artifactId, current.version)
      : null
  const [errors, setErrors] = useState<FrameErrors | null>(null)
  const [addingToDesign, setAddingToDesign] = useState(false)
  const role = useTeamRole(teamId)
  // Adding to a design writes it, which the backend refuses a Viewer.
  const canEdit = role !== undefined && role !== 'VIEWER'
  const Icon = current ? KIND_ICONS[current.kind] : Shapes
  const [pane, width] = usePaneWidth()

  const recordError = (version: number, message: string) => {
    setErrors((before) => {
      const messages = before?.version === version ? before.messages : []

      if (messages.includes(message) || messages.length >= MAX_ERRORS) return before

      return { version, messages: [...messages, message] }
    })
  }

  if (spreadsheet && !file)
    return (
      <PageMeta
        pageKey={ARTIFACT_PAGE}
        title={spreadsheet.title}
        icon={<FileText className="h-3.5 w-3.5" />}
        iconKey="xlsx"
      >
        <SpreadsheetView key={artifactId} source={spreadsheet.source} name={spreadsheet.title} />
      </PageMeta>
    )
  if (docx && !file)
    return (
      <PageMeta
        pageKey={ARTIFACT_PAGE}
        title={docx.title}
        icon={<FileText className="h-3.5 w-3.5" />}
        iconKey="docx"
      >
        <DocxView key={artifactId} source={docx.source} name={docx.title} />
      </PageMeta>
    )

  if (pdf && !file) return <PdfView key={artifactId} source={pdf.source} name={pdf.title} />

  return (
    <PageMeta
      pageKey={ARTIFACT_PAGE}
      title={current?.title ?? t('Artifact')}
      icon={<Icon className="h-3.5 w-3.5" />}
      iconKey={current?.kind ?? 'none'}
    >
      {current ? (
        <div ref={pane} className="@container flex min-h-0 flex-1 flex-col">
          <ArtifactToolbar
            active={isActive}
            density={toolbarDensity(width)}
            line={line}
            current={current}
            view={view}
            errors={errors?.version === current.version ? errors.messages : []}
            link={link}
            onView={setView}
            onStep={(next) => {
              if (!conversationId) return
              pickArtifactVersion(
                conversationId,
                artifactId,
                next === line.at(-1) ? null : next.version,
              )
            }}
            onAskAgent={onAskAgent}
            // A design runs its screens' scripts; a file's preview never does.
            onAddToDesign={
              canEdit && onOpenDesign && !file ? () => setAddingToDesign(true) : undefined
            }
            onSaveToBoards={
              file
                ? undefined
                : () => void saveToBoards(api.boardsCreate, teamId, current, conversationId)
            }
          />
          {onOpenDesign && addingToDesign && !file && (
            <AddToDesignDialog
              teamId={teamId}
              version={current}
              sessionId={conversationId ?? null}
              onClose={() => setAddingToDesign(false)}
              onAdded={(design) => onOpenDesign(design.id)}
            />
          )}
          <ArtifactBody
            teamId={teamId}
            version={current}
            view={current.kind === 'code' ? 'source' : view}
            locked={Boolean(file)}
            onError={(message) => recordError(current.version, message)}
          />
        </div>
      ) : (
        <EmptyState
          icon={Shapes}
          title={isFilePreviewId(artifactId) ? t('Preview not loaded') : t('Artifact not loaded')}
          description={
            isFilePreviewId(artifactId)
              ? t('Open it again from its file card in the chat.')
              : t(
                  'Open it from its card in the chat. Cards further up load once you scroll back to them.',
                )
          }
        />
      )}
    </PageMeta>
  )
}

function ArtifactBody({
  teamId,
  version,
  view,
  locked,
  onError,
}: {
  /** Resolves the files a document shows (`_reply-images` links) with the viewer's credentials. */
  teamId: string
  version: ArtifactVersion
  view: ArtifactViewMode
  /** A file, not an artifact: drawn in the locked frame, never run. */
  locked: boolean
  onError: (message: string) => void
}) {
  if (view === 'source') {
    return (
      <div className="min-h-0 flex-1 overflow-auto scrollbar-thin px-2 py-2 @[480px]:px-4 @[480px]:py-3">
        <MessageResponse>
          {fencedSource(version.content, artifactSourceLanguage(version))}
        </MessageResponse>
      </div>
    )
  }
  if (version.kind === 'html' && locked) {
    return (
      <div className="flex min-h-0 flex-1">
        <FilePreviewFrame html={version.content} title={version.title} className="h-full w-full" />
      </div>
    )
  }
  if (version.kind === 'html') {
    return (
      <div className="flex min-h-0 flex-1">
        <ArtifactFrame
          key={version.version}
          html={version.content}
          title={version.title}
          className="h-full w-full"
          onError={onError}
        />
      </div>
    )
  }
  if (version.kind === 'chart') {
    const chart = tryParseChartPayload(JSON.parse(version.content))

    return (
      chart && (
        <div className="flex min-h-0 flex-1 flex-col gap-3 bg-main p-4 @[480px]:p-8">
          {chart.description && <p className="text-[13px] text-secondary">{chart.description}</p>}
          <ChartPlot payload={chart} fill className="min-h-0 flex-1" />
        </div>
      )
    )
  }
  if (version.kind === 'svg') {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-white p-4 @[480px]:p-8">
        <img
          src={svgDataUrl(version.content)}
          alt={version.title}
          className="max-h-full max-w-full object-contain"
        />
      </div>
    )
  }

  return (
    <div className="min-h-0 flex-1 overflow-auto scrollbar-thin">
      <article className="mx-auto w-full max-w-[72ch] px-4 pb-12 pt-6 @[480px]:px-8 @[480px]:pb-16 @[480px]:pt-10">
        <MessageResponse className={ARTIFACT_DOCUMENT_TYPE} teamId={teamId}>
          {version.content}
        </MessageResponse>
      </article>
    </div>
  )
}

/** The dock pane's width, so the toolbar can fold controls away as it narrows. */
function usePaneWidth() {
  // A callback ref: the pane mounts only once its artifact has loaded.
  const [node, setNode] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)

  useEffect(() => {
    if (!node) return
    const resize = new ResizeObserver((entries) => {
      for (const entry of entries) setWidth(Math.round(entry.contentRect.width))
    })

    resize.observe(node)

    return () => resize.disconnect()
  }, [node])

  return [setNode, width] as const
}
