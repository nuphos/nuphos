import { Download, FileQuestion } from 'lucide-react'
import { Fragment, useEffect, useMemo, useState } from 'react'

import { ARTIFACT_DOCUMENT_TYPE } from '../components/agent/artifacts/artifactTypography'
import { EmptyState } from '../components/EmptyState'
import { t } from '../i18n'
import { DocxError, docxErrorCopy, loadDocx } from '../lib/docxPreview'

import type { DocxBlock, DocxErrorCode } from '../lib/docxPreview'
import type { DocxRun } from '../lib/docxXml'
import type { HeadingLevel } from '../lib/docxXmlMeta'

function renderRuns(runs: readonly DocxRun[]) {
  return runs.map((run, index) => {
    if ('br' in run) return <br key={index} />
    let node: React.ReactNode = run.text

    if (run.code)
      node = (
        <code className="rounded bg-surface-sunken px-1 py-0.5 font-mono text-[0.9em] text-main">
          {node}
        </code>
      )
    if (run.strike) node = <s>{node}</s>
    if (run.underline) node = <span className="underline">{node}</span>
    if (run.italic) node = <em>{node}</em>
    if (run.bold) node = <strong>{node}</strong>
    if (run.href)
      node = (
        <a
          href={run.href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline underline-offset-2"
        >
          {node}
        </a>
      )

    return <Fragment key={index}>{node}</Fragment>
  })
}

function Heading({ level, runs }: { level: HeadingLevel; runs: readonly DocxRun[] }) {
  const cls = 'font-semibold text-main'

  if (level === 1) return <h1 className={cls}>{renderRuns(runs)}</h1>
  if (level === 2) return <h2 className={cls}>{renderRuns(runs)}</h2>
  if (level === 3) return <h3 className={cls}>{renderRuns(runs)}</h3>
  if (level === 4)
    return <h4 className="mb-1.5 mt-5 text-[15px] font-semibold text-main">{renderRuns(runs)}</h4>
  if (level === 5)
    return <h5 className="mb-1 mt-4 text-[14px] font-semibold text-main">{renderRuns(runs)}</h5>

  return <h6 className="mb-1 mt-4 text-[13px] font-semibold text-secondary">{renderRuns(runs)}</h6>
}

function encodeImageDataUrl(mime: string, data: Uint8Array): string {
  const chunks: string[] = []

  for (let i = 0; i < data.length; i += 0x8000)
    chunks.push(String.fromCharCode(...data.subarray(i, i + 0x8000)))

  return `data:${mime};base64,${btoa(chunks.join(''))}`
}

function DocxImage({ mime, data, alt }: { mime: string; data: Uint8Array; alt: string }) {
  const src = useMemo(() => encodeImageDataUrl(mime, data), [mime, data])

  return (
    <figure className="my-4">
      <img
        src={src}
        alt={alt}
        className="max-h-[480px] max-w-full rounded border border-line-control object-contain"
      />
    </figure>
  )
}

/** Native-themed read-only Word document preview matching Markdown document typography. */
export function DocxDocument({ blocks }: { blocks: readonly DocxBlock[] }) {
  return (
    <div className="min-h-0 flex-1 overflow-auto bg-surface scrollbar-thin">
      <article
        className={`mx-auto w-full max-w-[72ch] px-4 pb-12 pt-6 text-main ${ARTIFACT_DOCUMENT_TYPE}`}
      >
        {blocks.map((block, index) => {
          if (block.type === 'heading')
            return <Heading key={index} level={block.level} runs={block.runs} />
          if (block.type === 'paragraph')
            return (
              <p key={index} className="my-3 whitespace-pre-wrap break-words text-main">
                {renderRuns(block.runs)}
              </p>
            )
          if (block.type === 'list') {
            const ListTag = block.ordered ? 'ol' : 'ul'

            return (
              <ListTag
                key={index}
                className={`my-3 space-y-1 pl-6 text-main ${block.ordered ? 'list-decimal' : 'list-disc'}`}
              >
                {block.items.map((item, itemIdx) => (
                  <li
                    key={itemIdx}
                    style={
                      item.level > 0 ? { marginLeft: `${String(item.level * 1.25)}rem` } : undefined
                    }
                    className="whitespace-pre-wrap break-words"
                  >
                    {renderRuns(item.runs)}
                  </li>
                ))}
              </ListTag>
            )
          }
          if (block.type === 'image')
            return <DocxImage key={index} mime={block.mime} data={block.data} alt={block.alt} />

          return (
            <div key={index} className="my-4 overflow-x-auto rounded border border-line-control">
              <table className="w-full border-collapse text-left text-[13px] leading-5 text-secondary">
                <tbody>
                  {block.rows.map((row, rowIdx) => (
                    <tr key={rowIdx} className="border-b border-line-control last:border-b-0">
                      {row.cells.map((cell, cellIdx) => {
                        const CellTag = cell.header ? 'th' : 'td'

                        return (
                          <CellTag
                            key={cellIdx}
                            colSpan={cell.colSpan}
                            className={
                              cell.header
                                ? 'border-r border-line-control bg-surface-sunken px-3 py-2 font-medium text-main last:border-r-0'
                                : 'border-r border-line-control px-3 py-2 align-top last:border-r-0'
                            }
                          >
                            {renderRuns(cell.runs)}
                          </CellTag>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        })}
      </article>
    </div>
  )
}

type ParseResult = {
  source: Uint8Array
  blocks: DocxBlock[] | null
  errorCode: DocxErrorCode | null
}

/** Parses and renders raw .docx bytes inside the Files pane or Artifact dock. */
export function DocxBytesPreview({
  bytes,
  onDownload,
  downloading,
}: {
  bytes: Uint8Array
  onDownload?: () => void
  downloading?: boolean
}) {
  const [state, setState] = useState<ParseResult | null>(null)

  useEffect(() => {
    const controller = new AbortController()

    void loadDocx(bytes, controller.signal).then(
      (parsed) => {
        if (controller.signal.aborted) return
        setState(
          parsed.length
            ? { source: bytes, blocks: parsed, errorCode: null }
            : { source: bytes, blocks: null, errorCode: 'invalid' },
        )
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        setState({
          source: bytes,
          blocks: null,
          errorCode: error instanceof DocxError ? error.code : 'invalid',
        })
      },
    )

    return () => controller.abort()
  }, [bytes])

  const current = state?.source === bytes ? state : null

  if (current?.errorCode) {
    const copy = docxErrorCopy(current.errorCode)

    return (
      <EmptyState
        icon={FileQuestion}
        title={copy.title}
        description={copy.description}
        primaryAction={
          onDownload
            ? {
                label: downloading ? t('Downloading…') : t('Download'),
                icon: Download,
                disabled: downloading,
                onClick: onDownload,
              }
            : undefined
        }
      />
    )
  }
  if (!current?.blocks)
    return (
      <div
        role="status"
        className="flex flex-1 items-center justify-center p-4 text-sm text-tertiary"
      >
        {t('Loading…')}
      </div>
    )

  return <DocxDocument blocks={current.blocks} />
}
