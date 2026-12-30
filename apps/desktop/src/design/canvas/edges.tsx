import { BaseEdge, EdgeLabelRenderer, getBezierPath } from '@xyflow/react'
import { useState } from 'react'

import { t } from '../../i18n'
import { isImeEscape } from '../../lib/imeEscape'

import { decodeText } from './helpers'

import type { EdgeProps } from '@xyflow/react'

export type FlowLinkData = {
  label?: string | null
  onLabelChange?: (label: string) => void
}

const STROKE = 'rgb(var(--color-text-primary))'

/** A flow arrow between two screens, with a label you can edit in place. */
export function FlowLinkEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected,
  markerEnd,
  data,
}: EdgeProps) {
  const d = (data ?? {}) as FlowLinkData
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [path, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
  })
  const label = decodeText(d.label ?? '')

  const startEditing = () => {
    if (!d.onLabelChange) return
    setDraft(label)
    setEditing(true)
  }
  const finish = () => {
    setEditing(false)
    if (draft.trim() !== label) d.onLabelChange?.(draft.trim())
  }

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        style={{ stroke: STROKE, strokeWidth: selected ? 2.5 : 1.75 }}
      />
      <EdgeLabelRenderer>
        <div
          style={{
            position: 'absolute',
            transform: `translate(-50%, -50%) translate(${String(labelX)}px, ${String(labelY)}px)`,
            pointerEvents: 'all',
          }}
          className="nodrag nopan"
          onDoubleClick={startEditing}
        >
          {editing ? (
            <input
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={finish}
              onKeyDown={(e) => {
                if (
                  e.key === 'Enter' &&
                  !e.nativeEvent.isComposing &&
                  e.nativeEvent.keyCode !== 229
                )
                  finish()
                if (e.key === 'Escape' && !isImeEscape(e.nativeEvent)) setEditing(false)
                e.stopPropagation()
              }}
              placeholder={t('Label')}
              aria-label={t('Link label')}
              className="h-6 w-36 rounded border border-action-primary bg-main px-2 text-[12px] text-main outline-none focus:ring-1 focus:ring-line-focus"
            />
          ) : label || selected ? (
            <span
              className="rounded-full border border-main bg-main px-2 py-0.5 text-[12px] text-secondary shadow-sm"
              title={t('Double-click to edit')}
            >
              {label || t('Add label')}
            </span>
          ) : null}
        </div>
      </EdgeLabelRenderer>
    </>
  )
}
