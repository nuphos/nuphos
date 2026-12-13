// The marks an object a post names wears in its card row and its chip (#6602).
import clsx from 'clsx'
import { Archive, Check, Circle, Clock, Inbox, Moon, Pause, Undo2 } from 'lucide-react'

import { AgentAvatar } from '../agent/AgentAvatar'
import { AgentProviderIcon } from '../agent/panel/icons'

import { entityState, TONE } from './entityRefParts'

import type { Tone } from './entityRefParts'
import type { ResolvedEntityRef } from '../../api/entity-ref-types'
import type { AgentProvider } from '../../types/runtime'

export type Entity = Extract<ResolvedEntityRef, { accessible: true }>

/** The object's own mark: a to-do's ring or check, a clock, an Inbox tray, a face. */
export function Glyph({ entity, size }: { entity: Entity; size: number }) {
  switch (entity.kind) {
    case 'todo':
      return entity.status === 'done' ? (
        <span
          className="grid shrink-0 place-items-center rounded-full bg-status-success text-white"
          style={{ width: size, height: size }}
        >
          <Check size={size * 0.62} strokeWidth={3} aria-hidden />
        </span>
      ) : (
        <Circle
          size={size}
          className={clsx('shrink-0', TONE[entityState(entity).tone])}
          aria-hidden
        />
      )
    case 'trigger':
      return entity.status === 'paused' ? (
        <Pause size={size} className="shrink-0 text-status-warning" aria-hidden />
      ) : (
        <Clock size={size} className="shrink-0 text-secondary" aria-hidden />
      )
    case 'decision':
      return (
        <Inbox
          size={size}
          className={clsx('shrink-0', TONE[entityState(entity).tone])}
          aria-hidden
        />
      )
    case 'thread':
      return entity.bot ? (
        <AgentAvatar
          agentId={entity.id}
          provider={entity.agentRuntime as AgentProvider}
          size={size}
          showBadge={false}
        />
      ) : (
        <AgentProviderIcon
          provider={entity.agentRuntime as AgentProvider}
          width={size}
          height={size}
          className="shrink-0"
        />
      )
  }
}

// A tile tinted for what waits on someone: an Inbox card still open, a paused schedule.
const TINT: Record<string, string> = {
  pending: 'bg-status-attention/10',
  paused: 'bg-status-warning/10',
}

/** A card row's leading lane: the to-do's ring and a Bot's face bare, anything else on a tile. */
export function Lead({ entity }: { entity: Entity }) {
  if (entity.kind === 'todo' || (entity.kind === 'thread' && entity.bot))
    return (
      <span className="grid size-7 shrink-0 place-items-center">
        <Glyph entity={entity} size={entity.kind === 'todo' ? 19 : 28} />
      </span>
    )

  return (
    <span
      className={clsx(
        'grid size-7 shrink-0 place-items-center rounded-lg',
        TINT[entity.status] ?? 'bg-surface-sunken',
      )}
    >
      <Glyph entity={entity} size={15} />
    </span>
  )
}

/** A running object's dot, with its halo; one waiting on the viewer, without. */
export function Dot({ tone }: { tone: Tone }) {
  return (
    <span
      className={clsx(
        'inline-block size-1.5 shrink-0 rounded-full',
        tone === 'success'
          ? 'bg-status-success ring-[3px] ring-status-success/20'
          : 'bg-status-attention',
      )}
      aria-hidden
    />
  )
}

const STATE_ICON: Record<string, typeof Check | undefined> = {
  snoozed: Moon,
  withdrawn: Undo2,
  archived: Archive,
}

/** The mark before a state's words in the meta line. */
export function StateMark({ entity, tone }: { entity: Entity; tone: Tone }) {
  if (entity.kind === 'thread' && (entity.status === 'running' || entity.status === 'waiting'))
    return <Dot tone={tone} />
  const Icon = tone === 'success' ? Check : STATE_ICON[entity.status]

  return Icon ? <Icon size={11} strokeWidth={2.5} className="shrink-0" aria-hidden /> : null
}
