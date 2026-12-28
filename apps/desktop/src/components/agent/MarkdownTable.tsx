import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { t } from '../../i18n'
import { Modal } from '../Modal'

import type { ReactNode, Ref } from 'react'

const ACTION = 'cursor-pointer hover:text-main'

/** The sideways scroller, which fades its right edge while more columns sit past it. */
function TableScroll({ table, children }: { table?: Ref<HTMLTableElement>; children?: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null)
  const [more, setMore] = useState(false)

  const measure = () => {
    const el = scroller.current

    if (el) setMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 1)
  }

  useLayoutEffect(measure)

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)

    for (const node of [scroller.current, scroller.current?.firstElementChild])
      if (node) observer.observe(node)

    return () => observer.disconnect()
  }, [])

  return (
    <div
      ref={scroller}
      className="md-table-scroll scrollbar-thin"
      data-more={more || undefined}
      onScroll={measure}
    >
      <table ref={table}>{children}</table>
    </div>
  )
}

/** A table as one filled block: no rules, sideways scroll, actions on hover. */
export function MarkdownTable({ children }: { children?: ReactNode }) {
  const table = useRef<HTMLTableElement>(null)
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)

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
        <TableScroll table={table}>{children}</TableScroll>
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
              <TableScroll>{children}</TableScroll>
            </div>
          </div>
        )}
      </Modal>
    </>
  )
}
