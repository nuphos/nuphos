import { AgentAvatar } from '../../components/agent/AgentAvatar'
import { FoldedList } from '../../components/agent/summary/FoldedList'
import { Avatar } from '../../components/Avatar'
import { useAgentSessions } from '../../components/sidebar/agentSessions'
import { chatTime } from '../../components/sidebar/chat-preview'
import { Button } from '../../components/ui/button'
import { useCurrentUser } from '../../hooks/useCurrentUser'
import { t } from '../../i18n'
import { useAgentAvatarPick } from '../../lib/agentAvatarChoices'
import { trustedAvatarURL } from '../../lib/avatarUrl'
import { useTeamMembers } from '../../lib/bindingAccess'

import { mentionExcerpt } from './mentionExcerpt'

import type { ChannelMention } from '../../api'

const SHOWN = 3
const FACE_SIZE = 36

/** Who wrote the mention: a person's photo, a Bot's face, or their initials where neither is known. */
function SenderFace({ teamId, mention }: { teamId: string; mention: ChannelMention }) {
  const { sender } = mention
  const id = sender?.id ?? ''
  const { data: conversations = [] } = useAgentSessions(teamId)
  const members = useTeamMembers(teamId)
  const pick = useAgentAvatarPick(id)

  if (sender?.type === 'agent') {
    const own = conversations.find((row) => row.sessionId === id)
    // A teammate's Bot is not listed itself, only among the faces of a chat it is in.
    const face = own
      ? { ...own, provider: own.agentRuntime }
      : conversations.flatMap((row) => row.faces ?? []).find((row) => row.id === id)?.agent

    if (pick === undefined ? face?.avatar : pick)
      return (
        <AgentAvatar
          agentId={id}
          avatar={face?.avatar}
          avatarBackground={face?.avatarBackground}
          provider={face?.provider}
          size={FACE_SIZE}
        />
      )
  }

  return (
    <Avatar
      src={trustedAvatarURL(members.find((member) => member.id === id)?.avatarURL)}
      name={sender?.name ?? t('Someone')}
      size={FACE_SIZE}
      className="rounded-full ring-1 ring-black/5 dark:ring-white/10"
    />
  )
}

function MentionRow({
  teamId,
  mention,
  onOpen,
}: {
  teamId: string
  mention: ChannelMention
  onOpen: (mention: ChannelMention, reply: boolean) => void
}) {
  const viewer = useCurrentUser()
  const name = mention.sender?.name ?? t('Someone')
  const time = chatTime(mention.at)
  const excerpt = mentionExcerpt(mention.text, [viewer?.name, viewer?.email, viewer?.username])

  return (
    <div className="relative flex items-center gap-3 rounded-[10px] px-2.5 py-2.5 transition-colors duration-150 hover:bg-state-hover">
      {/* Its ::after covers the row, so all of it opens the message; Reply sits above. */}
      <button
        type="button"
        onClick={() => onOpen(mention, false)}
        className="flex min-w-0 flex-1 items-start gap-3 text-left outline-none after:absolute after:inset-0 after:rounded-[10px] focus-visible:after:ring-1 focus-visible:after:ring-inset focus-visible:after:ring-line-focus"
      >
        <SenderFace teamId={teamId} mention={mention} />
        <span className="min-w-0 flex-1 text-[13px] leading-5">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="max-w-[60%] shrink-0 truncate font-medium text-main">{name}</span>
            {mention.title && mention.title !== name && (
              <span className="min-w-0 truncate text-secondary">
                {t('in {title}', { title: mention.title })}
              </span>
            )}
            {time && <span className="shrink-0 text-[12px] text-tertiary">· {time}</span>}
          </span>
          <span className="line-clamp-2 break-words text-secondary">
            {excerpt.before}
            {excerpt.mention && <span className="font-medium text-main">{excerpt.mention}</span>}
            {excerpt.after}
          </span>
        </span>
      </button>
      <Button
        variant="secondary"
        size="sm"
        className="relative shrink-0"
        onClick={() => onOpen(mention, true)}
      >
        {t('Reply')}
      </Button>
    </div>
  )
}

/**
 * The messages that @mention the viewer, newest first, in a card as wide as the question
 * below it. A row opens its message; Reply opens it with a reply to it started.
 */
export function ChannelMentions({
  teamId,
  mentions,
  onOpen,
}: {
  teamId: string
  mentions: ChannelMention[]
  onOpen: (mention: ChannelMention, reply: boolean) => void
}) {
  if (mentions.length === 0) return null
  const leaving = t('Leaves the Inbox once you reply, or catch up in a group')

  return (
    // However many are shown, the question below keeps room.
    <section className="max-h-[60%] shrink-0 overflow-y-auto">
      <div className="mx-auto w-full max-w-[640px] px-6 pb-12 pt-6">
        <div className="flex items-baseline gap-1.5 px-2.5 pb-2 text-[13px]">
          <h2 className="shrink-0 font-medium text-main">{t('Mentioned you')}</h2>
          <span className="text-tertiary tabular-nums">{mentions.length}</span>
          <span className="ml-auto truncate text-[12px] text-tertiary" title={leaving}>
            {leaving}
          </span>
        </div>
        <div className="surface-raised flex flex-col rounded-[14px] bg-surface-raised p-1">
          <FoldedList
            items={mentions}
            previewCount={SHOWN}
            chevron
            // Under the rows' text: past their padding and the face.
            moreClassName="mb-1.5 ml-[52px]"
            renderRow={(mention) => (
              <MentionRow
                key={mention.channelId}
                teamId={teamId}
                mention={mention}
                onOpen={onOpen}
              />
            )}
          />
        </div>
      </div>
    </section>
  )
}
