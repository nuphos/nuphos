import { Download, FileQuestion } from 'lucide-react'
import { useEffect, useState } from 'react'

import { api } from '../api'
import { EmptyState } from '../components/EmptyState'
import { Button } from '../components/ui/button'
import { toast } from '../components/ui/toast'
import { t } from '../i18n'
import { DOCX_MAX_BYTES, docxErrorCopy } from '../lib/docxPreview'

import { DocxBytesPreview } from './DocxDocument'

import type { DocxErrorCode } from '../lib/docxPreview'
import type { SpreadsheetSource } from '../lib/filePreviews'

type LoadState = {
  key: string
  bytes: Uint8Array | null
  errorCode: DocxErrorCode | null
}

export function DocxView({ source, name }: { source: SpreadsheetSource; name: string }) {
  const { teamId, groupId, fileId, channelId, size } = source
  const key = `${teamId}:${groupId}:${fileId}:${channelId ?? ''}:${String(size)}`
  const [state, setState] = useState<LoadState | null>(null)
  const [saving, setSaving] = useState(false)
  const overSize = size !== null && size > DOCX_MAX_BYTES

  useEffect(() => {
    if (overSize) return
    let cancelled = false

    async function read() {
      try {
        const data = await api.fileTransferReadOne({
          teamId,
          groupId,
          fileId,
          ...(channelId ? { channelId } : {}),
          maxBytes: DOCX_MAX_BYTES,
        })

        if (cancelled) return
        setState(
          data ? { key, bytes: data, errorCode: null } : { key, bytes: null, errorCode: 'invalid' },
        )
      } catch {
        if (!cancelled) setState({ key, bytes: null, errorCode: 'invalid' })
      }
    }
    void read()

    return () => {
      cancelled = true
    }
  }, [key, teamId, groupId, fileId, channelId, overSize])

  const download = async () => {
    setSaving(true)
    try {
      await api.fileTransferDownloadOne({
        teamId,
        groupId,
        fileId,
        fileName: name,
        ...(channelId ? { channelId } : {}),
      })
    } catch (error) {
      toast.apiError(t('Download failed'), error)
    } finally {
      setSaving(false)
    }
  }

  const current = state?.key === key ? state : null
  const errorCode: DocxErrorCode | null = overSize ? 'too_large' : (current?.errorCode ?? null)
  const copy = errorCode ? docxErrorCopy(errorCode) : null

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line-control p-3">
        <span className="min-w-0 flex-1 truncate text-sm text-main" title={name}>
          {name}
        </span>
        <Button variant="secondary" size="sm" disabled={saving} onClick={() => void download()}>
          {t('Download')}
        </Button>
      </div>
      {copy ? (
        <EmptyState
          icon={FileQuestion}
          title={copy.title}
          description={copy.description}
          primaryAction={{
            label: saving ? t('Downloading…') : t('Download'),
            icon: Download,
            disabled: saving,
            onClick: () => void download(),
          }}
        />
      ) : current?.bytes ? (
        <DocxBytesPreview
          bytes={current.bytes}
          downloading={saving}
          onDownload={() => void download()}
        />
      ) : (
        <div
          role="status"
          className="flex flex-1 items-center justify-center p-4 text-sm text-tertiary"
        >
          {t('Loading…')}
        </div>
      )}
    </div>
  )
}
