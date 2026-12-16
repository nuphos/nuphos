import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Bot, Check, ChevronRight, Link2Off } from 'lucide-react'
import { useState } from 'react'

import { t } from '../../i18n'
import { entityRefQuery } from '../../lib/query/entityRefs'
import { Modal } from '../Modal'

import { Dot, Glyph, Lead, StateMark } from './EntityMarks'
import { entityState, TONE } from './entityRefParts'

import type { Entity } from './EntityMarks'
import type { EntityRef, ResolvedEntityRef } from '../../api/entity-ref-types'
import type { ReactNode } from 'react'

export type { Entity } from './EntityMarks'
/** Opens an object the viewer can see: a sheet over the chat, or the place it lives. */
export type OpenEntity = (entity: Entity) => void

/** What the object is now; one that could not be read shows as unavailable rather than loading on. */
function useEntity(teamId: string, ref: EntityRef): ResolvedEntityRef | undefined {
  const { data, isError } = useQuery(entityRefQuery(teamId, ref))

  return data ?? (isError ? { ...ref, accessible: false } : undefined)
}

// A Trigger opens in its Bot's details; one with no Bot has nowhere to open.
const opens = (entity: Entity) => entity.kind !== 'trigger' || Boolean(entity.target.sessionId)

const ROW = 'relative flex h-12 w-full items-center gap-3 px-3 text-left'
// Between rows, inset past the leading lane.
const hairline = <span className="absolute top-0 right-0 left-[52px] h-px bg-line-control/60" />

/** One object as a card row; unavailable, a muted row with nothing to open. Without `onOpen`, it only shows. */
export function EntityRow({
  teamId,
  entity: ref,
  onOpen,
  divided = false,
}: {
  teamId: string
  entity: EntityRef
  onOpen?: OpenEntity
  divided?: boolean
}) {
  const entity = useEntity(teamId, ref)

  if (!entity) return <div className={ROW}>{divided && hairline}</div>
  if (!entity.accessible)
    return (
      <div className={clsx(ROW, 'cursor-default text-tertiary')}>
        {divided && hairline}
        <span className="grid size-7 shrink-0 place-items-center rounded-lg border border-dashed border-line-control">
          {entity.name ? <Bot size={14} aria-hidden /> : <Link2Off size={14} aria-hidden />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13.5px] leading-5">
            {entity.name ?? t('Item unavailable')}
          </span>
          <span className="block truncate text-[12px] leading-4">
            {entity.name ? t('Bot') : t('Removed or not shared with you')}
          </span>
        </span>
      </div>
    )
  const { kind, state, tone, struck } = entityState(entity)
  const open = opens(entity) ? onOpen : undefined
  const Row = open ? 'button' : 'div'

  return (
    <Row
      {...(open && { type: 'button' as const, onClick: () => open(entity) })}
      className={clsx(ROW, open && 'transition-colors hover:bg-surface-hover')}
    >
      {divided && hairline}
      <Lead entity={entity} />
      <span className="min-w-0 flex-1">
        <span
          className={clsx(
            'block truncate text-[13.5px] leading-5',
            entity.kind === 'todo' && entity.status === 'done' ? 'text-secondary' : 'text-primary',
            struck && 'text-tertiary line-through',
          )}
        >
          {entity.title}
        </span>
        <span className="flex items-center gap-1 truncate text-[12px] leading-4 text-tertiary">
          {kind}
          {state && (
            <>
              <span aria-hidden>·</span>
              <span className={clsx('flex min-w-0 items-center gap-1', TONE[tone])}>
                <StateMark entity={entity} tone={tone} />
                <span className="truncate">{state}</span>
              </span>
            </>
          )}
        </span>
      </span>
      {open && <ChevronRight size={14} className="shrink-0 text-tertiary" aria-hidden />}
    </Row>
  )
}

const CARD = 'w-full max-w-[380px] overflow-hidden rounded-xl'

/**
 * The objects a post carries, under it: one card, one grouped card for two or
 * three, and past three the first three and a row opening all of them.
 */
export function EntityTray({
  teamId,
  refs,
  onOpen,
}: {
  teamId: string
  refs: EntityRef[]
  onOpen: OpenEntity
}) {
  const [all, setAll] = useState(false)
  const first = useEntity(teamId, refs[0])
  const rows = (shown: EntityRef[], open: OpenEntity) =>
    shown.map((ref, i) => (
      <EntityRow
        key={`${ref.kind}:${ref.id}`}
        teamId={teamId}
        entity={ref}
        onOpen={open}
        divided={i > 0}
      />
    ))
  const more = refs.length - 3

  return (
    <div
      className={clsx(
        CARD,
        'mt-1',
        // One the viewer cannot see stands alone as a dashed outline.
        refs.length === 1 && first?.accessible === false
          ? 'border border-dashed border-line-control'
          : 'surface-raised bg-surface-raised',
      )}
    >
      {rows(more > 0 ? refs.slice(0, 3) : refs, onOpen)}
      {more > 0 && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className={clsx(ROW, 'h-10 pl-[52px] text-[13px] text-secondary hover:bg-surface-hover')}
        >
          {hairline}
          {t('+{count} more', { count: more })}
        </button>
      )}
      <Modal open={all} onClose={() => setAll(false)} title={t('Items')} width={420}>
        <div className="p-2">
          {rows(refs, (entity) => {
            setAll(false)
            onOpen(entity)
          })}
        </div>
      </Modal>
    </div>
  )
}

/** An object named mid-sentence: a 22px chip that lifts off the bubble, flush where it wraps. */
export function EntityChip({
  teamId,
  entity: ref,
  onOpen,
  children,
}: {
  teamId: string
  entity: EntityRef
  onOpen: OpenEntity
  /** The link's own words, shown until the object is read. */
  children: ReactNode
}) {
  const entity = useEntity(teamId, ref)
  const chip =
    'inline-flex h-[22px] max-w-full items-center gap-1 rounded-md px-1.5 align-middle text-[13px] leading-none'

  if (entity?.accessible === false)
    return (
      <span
        className={clsx(
          chip,
          'cursor-default border border-dashed border-line-control text-tertiary',
        )}
      >
        {entity.name ? <Bot size={12} aria-hidden /> : <Link2Off size={12} aria-hidden />}
        {entity.name ?? t('Unavailable')}
      </span>
    )
  if (!entity)
    return <span className={clsx(chip, 'surface-raised bg-surface-raised')}>{children}</span>
  const { tone, struck } = entityState(entity)
  const done = entity.kind === 'todo' && entity.status === 'done'
  const trail =
    tone === 'attention' || (tone === 'success' && entity.kind === 'thread') ? (
      <Dot tone={tone} />
    ) : (
      entity.kind === 'decision' &&
      tone === 'success' && <Check size={12} className="shrink-0 text-status-success" aria-hidden />
    )

  const Chip = opens(entity) ? 'button' : 'span'

  return (
    <Chip
      {...(Chip === 'button' && { type: 'button' as const, onClick: () => onOpen(entity) })}
      className={clsx(
        chip,
        'surface-raised bg-surface-raised',
        Chip === 'button' && 'hover:bg-surface-hover',
      )}
    >
      <Glyph entity={entity} size={13} />
      <span
        className={clsx(
          'truncate',
          done ? 'text-secondary' : 'text-primary',
          struck && 'text-tertiary line-through',
        )}
      >
        {entity.title}
      </span>
      {trail}
    </Chip>
  )
}
