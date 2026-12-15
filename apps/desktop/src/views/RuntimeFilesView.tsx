import {
  Copy,
  Download,
  ExternalLink,
  File,
  FileQuestion,
  Folder,
  FolderOpen,
  RefreshCw,
  Server,
} from 'lucide-react'
import { useState } from 'react'
import { createPortal } from 'react-dom'

import { PageMeta } from '../app/pageMeta'
import { ViewToggle } from '../components/agent/artifacts/ArtifactToolbar'
import { EmptyState } from '../components/EmptyState'
import { Table } from '../components/Table'
import { Breadcrumb } from '../components/toolbar-breadcrumb'
import { Button } from '../components/ui/button'
import { toast } from '../components/ui/toast'
import { useRuntimeFiles } from '../hooks/useRuntimeFiles'
import { useToolbarSlot } from '../hooks/useToolbarControls'
import { useWorkspaceTab } from '../hooks/useWorkspaceTab'
import { t } from '../i18n'
import { copyLinkWithFeedback } from '../lib/copyLink'
import { filePreviewKind } from '../lib/filePreviews'

import { RuntimeContentPreview, RuntimeMediaPreview } from './runtimeFilePreviews'
import { RuntimeFilesError } from './RuntimeFilesError'
import { isRetryableRuntimeFileError } from './runtimeFilesErrorState'

import type { ArtifactViewMode } from '../components/agent/artifacts/ArtifactToolbar'

export function RuntimeFilesView({
  teamId,
  filePath,
  onOpenConversation,
}: {
  teamId: string
  filePath?: string
  onOpenConversation: (sessionId: string) => void
}) {
  const { conversationId, refreshKey, isActive } = useWorkspaceTab()
  const {
    source,
    path,
    directory,
    preview,
    media,
    tooLarge,
    overLimit,
    error,
    errorCode,
    fileName,
    loading,
    navigate,
    openFile,
    refresh,
    download,
    openInBrowser,
  } = useRuntimeFiles(teamId, conversationId, isActive, refreshKey, filePath)
  const [downloading, setDownloading] = useState(false)
  const [opening, setOpening] = useState(false)
  const [docView, setDocView] = useState<ArtifactViewMode>('preview')
  const docKind = fileName && preview && 'text' in preview ? filePreviewKind(fileName) : null
  const navigationSlot = useToolbarSlot('left', isActive && Boolean(source))
  const runtimeSlot = useToolbarSlot('right', isActive)
  const filePathShown = `${path}/${fileName}`
  const entries = directory?.entries ?? []
  const folders =
    path === '/workspace' || path.startsWith('/workspace/') ? path.split('/').filter(Boolean) : []
  const breadcrumbs = folders.map((name, index) => ({
    label: index === 0 ? t('Project') : name,
    icon: index === 0 ? <FolderOpen className="h-3.5 w-3.5" /> : undefined,
    onClick:
      index < folders.length - 1 || fileName
        ? () => navigate(`/${folders.slice(0, index + 1).join('/')}`)
        : undefined,
  }))

  return (
    <PageMeta pageKey="team.files" title={t('Files')} icon={<FolderOpen className="h-3.5 w-3.5" />}>
      {navigationSlot &&
        createPortal(
          <div className="flex min-w-0 items-center gap-1">
            <Breadcrumb
              expand
              segments={
                fileName
                  ? [...breadcrumbs, { label: fileName, icon: <File className="h-3.5 w-3.5" /> }]
                  : breadcrumbs
              }
            />
          </div>,
          navigationSlot,
        )}
      {runtimeSlot &&
        createPortal(
          <div className="flex min-w-0 items-center gap-2">
            {source && (
              <span
                className="flex min-w-0 items-center gap-1.5 text-[11px] text-tertiary"
                title={source.label}
              >
                <Server className="h-3 w-3 shrink-0" strokeWidth={1.6} />
                <span className="truncate">{source.label}</span>
              </span>
            )}
            {fileName && !error && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('Copy path')}
                title={t('Copy path: {path}', { path: filePathShown })}
                onClick={() =>
                  void copyLinkWithFeedback(
                    filePathShown,
                    (value) => navigator.clipboard.writeText(value),
                    {
                      onSuccess: () => toast.success(t('Copied'), filePathShown),
                      onError: () => toast.error(t('Could not copy the path')),
                    },
                  )
                }
              >
                <Copy className="h-3.5 w-3.5" />
              </Button>
            )}
            {docKind && !loading && <ViewToggle view={docView} onView={setDocView} />}
            {/\.html?$/i.test(fileName) && !loading && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('Open in browser')}
                title={
                  source?.local
                    ? t('Open in browser')
                    : t("Open in browser (a copy of this file; files next to it won't load)")
                }
                disabled={opening}
                onClick={() => {
                  setOpening(true)
                  void openInBrowser().finally(() => setOpening(false))
                }}
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </Button>
            )}
            {media && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('Download file')}
                title={t('Download')}
                disabled={downloading}
                onClick={() => {
                  setDownloading(true)
                  void download().finally(() => setDownloading(false))
                }}
              >
                <Download className="h-3.5 w-3.5" />
              </Button>
            )}
            {(!error || isRetryableRuntimeFileError(errorCode)) && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('Refresh files')}
                title={t('Refresh files')}
                onClick={refresh}
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>,
          runtimeSlot,
        )}
      {error ? (
        <RuntimeFilesError
          teamId={teamId}
          error={error}
          errorCode={errorCode}
          filePath={filePathShown}
          isDirectory={!fileName}
          source={source}
          onRetry={refresh}
          onOpenConversation={onOpenConversation}
        />
      ) : !source ? (
        <EmptyState
          icon={FolderOpen}
          title={conversationId && loading ? t('Opening workspace…') : t('Runtime files')}
          description={
            conversationId
              ? loading
                ? undefined
                : t('Select a runtime for this task, then refresh Files.')
              : t('Select a runtime to browse its workspace.')
          }
        />
      ) : fileName ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface">
          {loading ? (
            <div
              className="flex flex-1 items-center justify-center gap-2 text-[12px] text-tertiary"
              role="status"
            >
              {t('Opening {name}…', { name: fileName })}
            </div>
          ) : preview ? (
            <RuntimeContentPreview
              key={filePathShown}
              preview={preview}
              fileName={fileName}
              teamId={teamId}
              view={docView}
            />
          ) : media ? (
            <RuntimeMediaPreview media={media} fileName={fileName} />
          ) : overLimit ? (
            <EmptyState
              icon={FileQuestion}
              title={t('Too large to open')}
              description={t('Files can open media up to 100 MiB.')}
            />
          ) : tooLarge ? (
            <EmptyState
              icon={FileQuestion}
              title={t('Too large to preview')}
              description={t('Files over 750 KiB can be downloaded instead.')}
              primaryAction={{
                label: downloading ? t('Downloading…') : t('Download'),
                icon: Download,
                disabled: downloading,
                onClick: () => {
                  setDownloading(true)
                  void download().finally(() => setDownloading(false))
                },
              }}
            />
          ) : (
            <EmptyState
              icon={FileQuestion}
              title={t('Preview unavailable')}
              description={t('This file could not be previewed.')}
            />
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <Table
            columns={[
              {
                key: 'name',
                header: t('Name'),
                grow: 1,
                minWidth: 140,
                primaryAction: true,
                onActivate: (entry) =>
                  entry.kind === 'directory'
                    ? navigate(`${path}/${entry.name}`)
                    : openFile(entry.name),
                render: (entry) => (
                  <span className="flex min-w-0 items-center gap-2">
                    {entry.kind === 'directory' ? (
                      <Folder className="h-3.5 w-3.5 shrink-0 text-primary" strokeWidth={1.6} />
                    ) : (
                      <File className="h-3.5 w-3.5 shrink-0 text-tertiary" strokeWidth={1.6} />
                    )}
                    <span className="truncate">{entry.name}</span>
                  </span>
                ),
              },
            ]}
            rows={entries}
            rowKey={(entry) => entry.name}
            loading={loading}
            empty={!directory ? t('No files loaded') : t('This folder is empty')}
            storageKey="runtime-files"
          />
          {directory && (
            <div className="flex shrink-0 items-center justify-between border-t border-main px-3 py-2 text-[11px] text-tertiary">
              <span>
                {directory.truncated
                  ? t('First 500 items')
                  : entries.length === 1
                    ? t('{n} item', { n: entries.length })
                    : t('{n} items', { n: entries.length })}
              </span>
              <span>{t('Read-only')}</span>
            </div>
          )}
        </div>
      )}
    </PageMeta>
  )
}
