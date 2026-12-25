import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { t } from '../../i18n'
import { Modal } from '../Modal'

import type { ReactNode } from 'react'

const ACTION = 'cursor-pointer hover:text-main'

/** A table as one filled block: no rules, sideways scroll, actions on hover. */
export function MarkdownTable({ children }: { children?: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null)
  const table = useRef<HTMLTableElement>(null)
  const [more, setMore] = useState(false)
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)

  const measure = () => {
    const el = scroller.current

    if (el) setMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 1)
  }

  useLayoutEffect(measure)

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)

    if (scroller.current) observer.observe(scroller.current)
    if (table.current) observer.observe(table.current)

    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)

    return () => clearTimeout(timer)
  }, [copied])

  // Tab-separated, so it pastes into a spreadsheet as cells.
  const copy = () => {
    if (!table.current) return
    const rows = Array.from(table.current.rows, (row) =>
      Array.from(row.cells, (cell) => cell.textContent.trim()).join('\t'),
    )

    void navigator.clipboard.writeText(rows.join('\n')).then(
      () => setCopied(true),
      () => setCopied(false),
    )
  }

  return (
    <>
      <div className="md-table">
        <div
          ref={scroller}
          className="md-table-scroll scrollbar-thin"
          data-more={more || undefined}
          onScroll={measure}
        >
          <table ref={table}>{children}</table>
        </div>
        <div className="md-table-actions">
          <button type="button" className={ACTION} onClick={copy}>
            {copied ? t('Copied') : t('Copy')}
          </button>
          <button type="button" className={ACTION} onClick={() => setExpanded(true)}>
            {t('Expand')}
          </button>
        </div>
      </div>
      <Modal open={expanded} onClose={() => setExpanded(false)} title={t('Table')} width={1100}>
        {expanded && (
          <div className="message-response selectable min-w-0 px-5 pb-5 text-[14px] text-main">
            <div className="md-table">
              <div className="md-table-scroll scrollbar-thin">
                <table>{children}</table>
              </div>
            </div>
          </div>
        )}
      </Modal>
    </>
  )
}
