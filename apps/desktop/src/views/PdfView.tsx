import { FileText } from 'lucide-react'
import { useState } from 'react'

import { PageMeta } from '../app/pageMeta'
import { api } from '../api'
import { PdfFrame } from '../components/agent/panel/MediaPreview'
import { Button } from '../components/ui/button'
import { toast } from '../components/ui/toast'
import { t } from '../i18n'
import { ARTIFACT_PAGE } from '../lib/sessionArtifacts'

import type { SpreadsheetSource } from '../lib/filePreviews'

/** A PDF opened from its card, in the dock: the file's name and Download above the page. */
export function PdfView({ source, name }: { source: SpreadsheetSource; name: string }) {
  const [saving, setSaving] = useState(false)

  const download = async () => {
    setSaving(true)
    try {
      await api.fileTransferDownloadOne({
        teamId: source.teamId,
        groupId: source.groupId,
        fileId: source.fileId,
        fileName: name,
        ...(source.channelId ? { channelId: source.channelId } : {}),
      })
    } catch (error) {
      toast.apiError(t('Download failed'), error)
    } finally {
      setSaving(false)
    }
  }

  return (
    <PageMeta
      pageKey={ARTIFACT_PAGE}
      title={name}
      icon={<FileText className="h-3.5 w-3.5" />}
      iconKey="pdf"
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-line-control p-3">
          <span className="min-w-0 flex-1 truncate text-sm text-main" title={name}>
            {name}
          </span>
          <Button variant="secondary" size="sm" disabled={saving} onClick={() => void download()}>
            {saving ? t('Downloading…') : t('Download')}
          </Button>
        </div>
        <div className="min-h-0 flex-1">
          <PdfFrame key={`${source.groupId}:${source.fileId}`} source={source} name={name} docked />
        </div>
      </div>
    </PageMeta>
  )
}
