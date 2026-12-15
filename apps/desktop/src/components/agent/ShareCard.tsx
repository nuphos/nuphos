import { Popover } from '@base-ui/react/popover'
import clsx from 'clsx'
import { Check, Copy, Link2, Loader2, UserPlus } from 'lucide-react'
import { useState } from 'react'

import { useSuspendTitlebarDrag } from '../../hooks/useSuspendTitlebarDrag'
import { t } from '../../i18n'
import { Button } from '../ui/button'
import { toast } from '../ui/toast'

import { joinNames } from './joinNames'
import { PersonFace } from './PersonFace'
import { PresenceTag } from './PresenceTag'
import { ParticipantMenu } from './ShareAccess'

import type { AgentConversationParticipant } from '../../api/agent-types'
import type { Pickable } from './PersonFace'

// The pieces of the Share card in SessionParticipants (the picker lives in
// TeammatePicker). The card owns who is picked, who was just added, and what is busy.

const AVATAR_SIZE = 22
// Reuse the ring the IAM avatar group uses, recoloured for the agent titlebar so
// overlapping avatars read as separate discs.
const AVATAR_CHROME = 'shrink-0 !rounded-full border-2 border-agentCanvas !shadow-none'
const VISIBLE_AVATARS = 3

export function AvatarStack({
  participants,
  visible = VISIBLE_AVATARS,
}: {
  participants: AgentConversationParticipant[]
  /** A narrow pane header shows one avatar, then "+N". */
  visible?: number
}) {
  if (participants.length === 0) return null
  const hidden = participants.length - visible

  return (
    <span className="flex -space-x-1.5">
      {participants.slice(0, visible).map((participant) => (
        <PersonFace
          key={participant.id}
          person={participant}
          size={AVATAR_SIZE}
          className={clsx(AVATAR_CHROME, participant.deactivated && 'opacity-50')}
        />
      ))}
      {hidden > 0 && (
        <span
          className={clsx(
            AVATAR_CHROME,
            'flex items-center justify-center bg-surface-sunken text-[10px] text-secondary',
          )}
          style={{ width: AVATAR_SIZE, height: AVATAR_SIZE }}
        >
          +{hidden}
        </span>
      )}
    </span>
  )
}

/** The titlebar button's face: Add people on a task, Members in a group chat. A narrow pane keeps one avatar, or an icon. */
export function ShareButtonFace({
  participants,
  compact,
  chat,
}: {
  participants: AgentConversationParticipant[]
  compact?: boolean
  chat?: boolean
}) {
  const label = chat ? t('Members') : t('Add people')

  if (!compact)
    return (
      <>
        <AvatarStack participants={participants} />
        {label}
      </>
    )

  return (
    <>
      <AvatarStack participants={participants} visible={1} />
      {participants.length === 0 && <UserPlus className="h-3.5 w-3.5" aria-hidden />}
      <span className="sr-only">{label}</span>
    </>
  )
}

/** Lives inside the portal, so the titlebar stops dragging exactly while the card is open. */
export function TitlebarDragSuspender() {
  useSuspendTitlebarDrag(true)

  return null
}

const SECTION_LABEL = 'px-1 text-[11px] font-medium text-tertiary'

const CHECK_BADGE =
  't-share-pop absolute flex h-4 w-4 items-center justify-center rounded-full border-2 border-main text-white'

export function CheckBadge({ className }: { className: string }) {
  return (
    <span className={clsx(CHECK_BADGE, className)}>
      <Check className="h-2.5 w-2.5" strokeWidth={3} />
    </span>
  )
}

/** The link with its Copy button, above who that link opens for. */
export function ShareLink({ url, children }: { url: string; children: React.ReactNode }) {
  const [copied, setCopied] = useState(false)
  const onCopy = () => {
    navigator.clipboard
      .writeText(url)
      .then(() => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1200)
      })
      .catch(() => toast.error(t('Could not copy the link')))
  }

  return (
    <div className="flex flex-col rounded-lg border border-line-control/60">
      <div className="flex items-center gap-2 py-1 pl-2.5 pr-1">
        <Link2 className="h-3.5 w-3.5 shrink-0 text-tertiary" strokeWidth={2} />
        <span className="min-w-0 flex-1 truncate text-[12px] text-secondary">
          {url.replace(/^https?:\/\//, '')}
        </span>
        <button
          type="button"
          onClick={onCopy}
          className={clsx(
            'flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-[12px] font-medium transition-colors hover:bg-state-hover',
            copied ? 'text-success' : 'text-secondary hover:text-main',
          )}
        >
          {copied ? (
            <Check key="copied" className="t-share-pop h-3 w-3" strokeWidth={2.5} />
          ) : (
            <Copy className="h-3 w-3" strokeWidth={2} />
          )}
          {copied ? t('Copied') : t('Copy')}
        </button>
      </div>
      <div className="border-t border-line-control/60">{children}</div>
    </div>
  )
}

/**
 * Everyone here. A participant replies while they may use the computer the
 * session runs on; one who may not is shown as reading only, and why.
 */
export function ParticipantList({
  participants,
  currentUserId,
  canManage,
  pending,
  label = t('People'),
  onAllowReply,
  onRemove,
  presenceNote,
}: {
  participants: AgentConversationParticipant[]
  label?: string
  currentUserId: string
  canManage: boolean
  pending: string | null
  /** Invite a participant who reads only again, which offers them use of the computer. */
  onAllowReply: (participant: AgentConversationParticipant) => void
  /** On the viewer's own row, this is leaving. */
  onRemove: (participant: AgentConversationParticipant) => void
  /** Why a Bot that cannot reply is out, and what to do next (#6838). */
  presenceNote?: (participant: AgentConversationParticipant) => string | undefined
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className={SECTION_LABEL}>{label}</div>
      {participants.map((participant) => {
        const person = !participant.isOwner && !participant.agent
        const self = person && participant.id === currentUserId
        const note = presenceNote?.(participant)

        return (
          <div key={participant.id} className="rounded-md hover:bg-state-hover">
            <div className="flex h-7 items-center gap-2 px-1 text-[13px]">
              <PersonFace
                person={participant}
                size={18}
                className={clsx('!rounded-full', participant.deactivated && 'opacity-50')}
              />
              <span className="min-w-0 flex-1 truncate text-main">
                {participant.name}
                {participant.id === currentUserId && (
                  <span className="text-tertiary"> {t('(you)')}</span>
                )}
              </span>
              {participant.isOwner && (
                <span className="px-1.5 text-[12px] text-tertiary">{t('Owner')}</span>
              )}
              {participant.agent?.presence && (
                <PresenceTag presence={participant.agent.presence} note={note} />
              )}
              {participant.agent?.removable && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending !== null}
                  onClick={() => onRemove(participant)}
                >
                  {t('Remove')}
                </Button>
              )}
              {person && canManage && !self && (
                <ParticipantMenu
                  canReply={participant.role !== 'view'}
                  disabled={pending !== null}
                  onAllowReply={() => onAllowReply(participant)}
                  onRemove={() => onRemove(participant)}
                />
              )}
              {person && !canManage && (
                <span
                  className="px-1.5 text-[12px] text-tertiary"
                  title={
                    participant.role === 'view'
                      ? t('They can reply once they can use the computer this task runs on.')
                      : undefined
                  }
                >
                  {participant.role === 'view' ? t('Can view') : t('Can reply')}
                </span>
              )}
              {self && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending !== null}
                  onClick={() => onRemove(participant)}
                >
                  {t('Leave')}
                </Button>
              )}
            </div>
            {note && (
              <div className="pb-1 pl-[30px] pr-1 text-[12px] leading-snug text-tertiary">
                {note}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** What the card turns into once an invite lands: who was added, with Undo. */
export function AddedReceipt({
  added,
  detail,
  undoing,
  onUndo,
}: {
  added: Pickable[]
  /** What they can now do, e.g. "They can view and reply". */
  detail: string
  undoing: boolean
  onUndo: () => void
}) {
  return (
    <div className="t-share-in flex flex-col items-center p-4 text-center">
      <span className="relative mb-3 flex -space-x-2">
        {added.slice(0, 3).map((member) => (
          <PersonFace
            key={member.id}
            person={member}
            size={32}
            className="!rounded-full border-2 border-main"
          />
        ))}
        <CheckBadge className="-bottom-0.5 -right-1 bg-success" />
      </span>
      <div className="text-[13px] font-medium text-main">
        {t('Added {names}', { names: joinNames(added.map((member) => member.name)) })}
      </div>
      <div className="mt-0.5 text-[12px] text-tertiary">{detail}</div>
      <div className="mt-4 grid w-full grid-cols-2 gap-2">
        <Button variant="secondary" size="sm" disabled={undoing} onClick={onUndo}>
          {undoing && <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />}
          {t('Undo')}
        </Button>
        <Popover.Close render={<Button variant="neutral" size="sm" />}>{t('Done')}</Popover.Close>
      </div>
    </div>
  )
}
