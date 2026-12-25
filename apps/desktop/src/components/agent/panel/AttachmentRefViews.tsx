import clsx from 'clsx'
import { Image as ImageIcon, Play } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'

import { t } from '../../../i18n'

import { AttachmentRefsContext, useAttachmentRefs, useRefTarget } from './attachmentRefContext'
import { nextRefNumber, parseRefHref, referencedRefs, refKind } from './attachmentRefs'

import type { RefTarget } from './attachmentRefContext'
import type { RefKey, RefSource } from './attachmentRefs'
import type { ReactNode } from 'react'

export function AttachmentRefsProvider({
  sources,
  text,
  children,
}: {
  sources: RefSource[]
  text: string
  children: ReactNode
}) {
  const [targets, setTargets] = useState<ReadonlyMap<RefKey, RefTarget>>(new Map())
  const [active, setActive] = useState<RefKey | null>(null)
  const register = useCallback((key: RefKey, target: RefTarget) => {
    setTargets((prev) => new Map(prev).set(key, target))

    return () =>
      setTargets((prev) => {
        if (prev.get(key) !== target) return prev
        const next = new Map(prev)

        next.delete(key)

        return next
      })
  }, [])
  const keys = new Map<string, RefKey>()
  const counts = { image: 0, video: 0 }

  for (const { source, names } of sources)
    for (const name of names) {
      const kind = refKind(name)

      if (kind) keys.set(`${source}\n${name}`, `${kind}:${nextRefNumber(counts, kind)}`)
    }
  const referenced = referencedRefs(text, counts)
  const signature = JSON.stringify([[...keys], [...referenced]])
  const lookup = useMemo(
    () => ({
      keyOf: (source: string, name: string) => keys.get(`${source}\n${name}`),
      referenced,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signature],
  )
  const value = useMemo(
    () => ({ ...lookup, targets, register, active, setActive }),
    [lookup, targets, register, active],
  )

  return <AttachmentRefsContext.Provider value={value}>{children}</AttachmentRefsContext.Provider>
}

/** A tile a chip can point at: its number badge, and the ring while either is hovered. */
export function RefTile({
  source,
  fileName,
  url,
  video = false,
  onOpen,
  children,
}: {
  source: string
  fileName: string
  url?: string
  video?: boolean
  onOpen: () => void
  children: ReactNode
}) {
  const refs = useAttachmentRefs()
  const key = refs?.keyOf(source, fileName)

  useRefTarget(key, url, video, onOpen)
  const referenced = key !== undefined && refs?.referenced.has(key)

  return (
    <div
      className={clsx('relative flex-shrink-0', key && refs?.active === key && 'attachment-active')}
      onMouseEnter={() => referenced && refs?.setActive(key)}
      onMouseLeave={() => referenced && refs?.setActive(null)}
    >
      {children}
      {referenced && <span className="attachment-badge">{key.split(':')[1]}</span>}
    </div>
  )
}

/** The `[Image #N]` / `[Video #N]` a message was sent with, as a chip. */
export function AttachmentRefChip({ href }: { href: string }) {
  const refs = useAttachmentRefs()
  const ref = parseRefHref(href)

  if (!ref) return null
  const key: RefKey = `${ref.kind}:${ref.n}`
  const target = refs?.targets.get(key)
  const n = String(ref.n)

  return (
    <button
      type="button"
      className={clsx('attachment-chip', refs?.active === key && 'attachment-active')}
      onClick={target?.open}
      disabled={!target}
      onMouseEnter={() => refs?.setActive(key)}
      onMouseLeave={() => refs?.setActive(null)}
      onFocus={() => refs?.setActive(key)}
      onBlur={() => refs?.setActive(null)}
    >
      <span className="attachment-chip-thumb" data-video={ref.kind === 'video' || undefined}>
        {ref.kind === 'video' ? (
          <>
            {target?.url && <video src={target.url} muted preload="metadata" />}
            <Play className="h-2 w-2 fill-current" />
          </>
        ) : target?.url ? (
          <img src={target.url} alt="" />
        ) : (
          <ImageIcon className="h-3 w-3" />
        )}
      </span>
      {ref.kind === 'video' ? t('Video {n}', { n }) : t('Image {n}', { n })}
    </button>
  )
}
