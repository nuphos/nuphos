// The live objects a post names (#6602): read from its parts and its links, and
// what each says of itself now.
import { t } from '../../i18n/index.ts'
import { outsideFences } from '../agent/panel/messageMentionText.ts'

import type { AgentPersistedMessage } from '../../api/agent-types'
import type { EntityRef, EntityRefKind, ResolvedEntityRef } from '../../api/entity-ref-types.ts'

const KINDS = new Set<unknown>(['todo', 'trigger', 'decision', 'thread'])
const isKind = (kind: unknown): kind is EntityRefKind => KINDS.has(kind)

/** The objects a post carries as `entity-ref` parts, shown under it. */
export function entityRefsOf(message: AgentPersistedMessage): EntityRef[] {
  return message.parts.flatMap((part) => {
    const { type, kind, id } = (part ?? {}) as { type?: unknown; kind?: unknown; id?: unknown }

    return type === 'entity-ref' && isKind(kind) && typeof id === 'string' ? [{ kind, id }] : []
  })
}

// The sanitizer drops a `nuphos:` href; a fragment one, as mentions use, it keeps.
const REF_HREF = '#ref:'
// An ObjectId, UUID or tool call id, as long as resolve takes; any other link stays a link.
const REF = '(todo|trigger|decision|thread)/([\\w-]{1,100})'
const NUPHOS_LINK = new RegExp(`\\]\\(nuphos://${REF}\\)`, 'g')
const REF_LINK = new RegExp(`^${REF_HREF}${REF}$`)

/** Text's `[title](nuphos://<kind>/<id>)` links, as links the chat draws as chips. */
export function linkEntityRefs(text: string): string {
  if (!text.includes('nuphos://')) return text

  return outsideFences(text, (prose) => prose.replace(NUPHOS_LINK, `](${REF_HREF}$1/$2)`))
}

/** The object a chip link names, if it is one. */
export function entityRefOfHref(href: string): EntityRef | null {
  const [, kind, id] = REF_LINK.exec(href) ?? []

  return isKind(kind) && id ? { kind, id } : null
}

export type Tone = 'quiet' | 'attention' | 'success' | 'warning'

/** Each tone's text color. */
export const TONE: Record<Tone, string> = {
  quiet: 'text-tertiary',
  attention: 'text-status-attention',
  success: 'text-status-success',
  warning: 'text-status-warning',
}
type Accessible = Extract<ResolvedEntityRef, { accessible: true }>

const DAY_MS = 86_400_000
const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0)
const time = (at: Date) => at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const date = (at: Date) => at.toLocaleDateString([], { month: 'short', day: 'numeric' })

/** "Due today, 5:00 PM", the weekday within a week ("Fri, 10:00 AM"), otherwise the date. */
function dueLabel(at: Date, now: number) {
  const days = Math.round((startOfDay(at.getTime()) - startOfDay(now)) / DAY_MS)

  if (days === 0) return t('Due today, {time}', { time: time(at) })
  if (days > 0 && days < 7) return `${at.toLocaleDateString([], { weekday: 'short' })}, ${time(at)}`

  return date(at)
}

/** What a card's second line says after its kind, and in which tone. */
export function entityState(
  ref: Accessible,
  now = Date.now(),
): { kind: string; state?: string; tone: Tone; struck?: boolean } {
  const kind = {
    todo: t('Todo'),
    trigger: t('Schedule'),
    decision: t('Inbox'),
    thread: ref.bot ? t('Bot') : t('Task'),
  }[ref.kind]
  const quiet = (state?: string) => ({ kind, state, tone: 'quiet' as const })

  switch (ref.kind) {
    case 'todo': {
      if (ref.status === 'done') {
        const state = ref.doneAt ? `${t('Done')} · ${date(new Date(ref.doneAt))}` : t('Done')

        return { kind, state, tone: 'success' }
      }
      const due = ref.dueAt ? new Date(ref.dueAt) : null

      if (due && due.getTime() < now)
        return { kind, state: `${t('Overdue')} · ${date(due)}`, tone: 'attention' }

      return quiet(due ? dueLabel(due, now) : undefined)
    }
    case 'trigger': {
      const status = { active: t('Active'), paused: t('Paused') }[ref.status] ?? t('Ended')
      const state = [ref.scheduleLabel, status].filter(Boolean).join(' · ')

      return ref.status === 'paused' ? { kind, state, tone: 'warning' } : quiet(state)
    }
    case 'decision':
      if (ref.status === 'pending') return { kind, state: t('Needs your reply'), tone: 'attention' }
      if (ref.status === 'answered') return { kind, state: t('Answered'), tone: 'success' }
      if (ref.status === 'snoozed') return quiet(t('Snoozed'))

      return { ...quiet(t('Withdrawn')), struck: true }
    case 'thread':
      if (ref.status === 'running') return { kind, state: t('Running'), tone: 'success' }
      if (ref.status === 'waiting') return { kind, state: t('Waiting for you'), tone: 'attention' }

      if (ref.status === 'archived') return quiet(t('Archived'))

      // A Task at rest is done; a Bot at rest is simply there.
      return quiet(ref.bot ? undefined : t('Done'))
  }
}
