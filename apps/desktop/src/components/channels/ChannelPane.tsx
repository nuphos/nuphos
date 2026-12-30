import { useRef, useState, useSyncExternalStore } from 'react'

import { api } from '../../api'
import { t } from '../../i18n'
import { runtimeStateOf, subscribeRuntimeStates } from '../../lib/agentRuntimeStates'
import { keepCallMessageVisible } from '../../lib/live-voice/callStore'
import { runtimeTurnActive } from '../../lib/runtimeExecution'
import { makeAttachmentTurn } from '../agent/panel/attachments'
import { ChatColumn } from '../agent/panel/ChatColumn'
import { Composer } from '../agent/panel/Composer'
import { composerDraftKey } from '../agent/panel/composerDrafts'
import { FileDropZone } from '../agent/panel/FileDropZone'
import { JumpToLatestButton } from '../agent/panel/JumpToLatestButton'
import { RuntimeMoveConfirm } from '../agent/panel/RuntimeMoveConfirm'
import { useConversationRead } from '../agent/panel/useConversationRead'
import {
  VisualizePromptContext,
  useLocalPromptSeed,
} from '../agent/visualize/visualizePromptContext'
import { useLiveVoiceTranscript } from '../live-voice/useLiveVoiceTranscript'
import { HeaderEdge } from '../ui/header-edge'
import { toast } from '../ui/toast'

import { botOfChannel, ownsBot } from './botChannel'
import { BotDetailsPanel } from './BotDetails'
import { ChannelEmptyState } from './ChannelEmptyState'
import { ChannelMessages } from './ChannelMessages'
import { ReplyingBanner } from './channelParts'
import { consumeChannelSeed, useChannelSeed } from './channelSeed'
import { ChannelTitlebar } from './ChannelTitlebar'
import { GroupBotDetails } from './GroupBotDetails'
import { OnboardingConnectorActions } from './OnboardingConnectorActions'
import { useCaughtUp } from './postJump'
import { sendingPost, stillSending } from './sendingPosts'
import { toolApprovalRows } from './toolApprovalRows'
import { useBotChatCards } from './useBotChatCards'
import { useBotChatQuestions } from './useBotChatQuestions'
import { useBotComposerControls } from './useBotComposerControls'
import { useBotDesktops } from './useBotDesktops'
import { useBotTaskEntry } from './useBotTaskEntry'
import { useBotChatFallback } from './useBotWork'
import { useChannel } from './useChannel'
import { useNamedBot } from './useNamedBot'
import { useStickToBottom } from './useStickToBottom'

import type { AgentMessageReply, AgentPersistedMessage } from '../../api'
import type { UserInfo } from '../../types'
import type { ComposerSend } from '../agent/panel/composerMentionChips'
import type { AgentPromptSeed } from '../agent/panel/model'
import type { ReactNode } from 'react'

export function ChannelPane({
  teamId,
  channelId,
  user,
  dockOpen,
  visible = true,
  grip,
  titlebarLeading,
  titlebarClassName,
  onOpenSession,
  onOpenTask,
  onOpenNuphosLink,
  onOpenAgentSettings,
}: {
  teamId: string
  channelId: string
  user: UserInfo
  dockOpen: boolean
  visible?: boolean
  grip?: ReactNode
  titlebarLeading?: ReactNode
  titlebarClassName?: string
  onOpenSession: (sessionId: string) => void
  onOpenTask?: (sessionId: string) => void
  onOpenNuphosLink?: (href: string, beside?: boolean) => boolean
  /** Opens the settings where the team's computers and their agents are kept. */
  onOpenAgentSettings?: () => void
}) {
  const { detail, chat, agents, refresh } = useChannel(teamId, channelId, visible)
  const [restore, setRestore] = useState<AgentPromptSeed | null>(null)
  const unsent = useRef<{ key: string; id: string } | null>(null)
  const [sending, setSending] = useState<AgentPersistedMessage[]>([])
  const [replying, setReplying] = useState<AgentMessageReply | null>(null)
  const [composer, setComposer] = useState<HTMLDivElement | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const dropRef = useRef<((dt: DataTransfer) => void) | null>(null)
  const title = chat ? chat.title || t('New Group Chat') : ''
  const bot = botOfChannel(chat)
  const [named, openBot] = useNamedBot(bot)
  const botState = useSyncExternalStore(subscribeRuntimeStates, () => runtimeStateOf(bot))
  const preparingFirstReply = runtimeTurnActive(botState)
  const botOwned = ownsBot(teamId, bot, user.id, detail && agents)
  const lent = { manage: onOpenAgentSettings, agents, id: channelId, title, detail, chat }
  const controls = useBotComposerControls([teamId, bot, botOwned, user, refresh, lent])
  // An agent's visualizations and follow-up chips seed this chat's composer.
  // So does a page that opens this chat to ask something, such as a dashboard panel.
  const asked = useChannelSeed(channelId)
  const prompt = useLocalPromptSeed(
    restore ?? asked,
    () => (restore ? setRestore(null) : consumeChannelSeed(channelId)),
    Boolean(detail && !detail.readOnly),
  )
  const { canOpenTask, earlier } = useBotTaskEntry(teamId, bot, botOwned)

  useConversationRead(channelId, visible, useCaughtUp(channelId, scrollRef))
  useBotDesktops(teamId, channelId, bot, botState, botOwned)
  const stored = detail?.messages ?? []
  const pending = stillSending(stored, sending)

  if (pending !== sending) setSending(pending)
  const allMessages = [...stored, ...pending]
  const liveVoice = useLiveVoiceTranscript(channelId, allMessages, Boolean(detail))
  const messages = liveVoice.visible
  const { stickToBottom, jump } = useStickToBottom(scrollRef, composer, messages)
  const questions = useBotChatQuestions(
    teamId,
    bot,
    botOwned,
    detail?.questionsBotId ?? bot,
    onOpenSession,
    !allMessages.length,
  )
  const approvals = toolApprovalRows(teamId, bot, botOwned, botState)
  const cards = useBotChatCards(teamId, channelId, bot, canOpenTask, onOpenNuphosLink)
  const fallbackBot = useBotChatFallback(teamId, channelId, bot, detail && agents, allMessages)
  const send: ComposerSend = (...args) => {
    void postDraft(...args)

    return true
  }

  function focusComposer() {
    requestAnimationFrame(() =>
      composer?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus(),
    )
  }

  async function postDraft(...[text, paths, mentions, options]: Parameters<ComposerSend>) {
    if (!text.trim() && paths.length === 0) return
    const reply = replying ?? undefined
    const key = [reply?.id, text, ...paths].join('\n')
    const id = unsent.current?.key === key ? unsent.current.id : crypto.randomUUID()
    const files = paths.length
      ? makeAttachmentTurn(text, paths, teamId, { previews: options?.imageThumbs })
      : null

    unsent.current = { key, id }
    keepCallMessageVisible(channelId, id)
    stickToBottom()
    setReplying(null)
    setSending((posts) => [
      ...posts,
      sendingPost(id, text, user, files?.optimisticPart(), mentions, reply),
    ])
    try {
      const upload = files ? (await files.runUpload()).groupId : undefined

      await api.agentPostChannelMessage(
        channelId,
        teamId,
        text,
        id,
        upload,
        mentions?.map((mention) => mention.id),
        reply?.id,
      )
    } catch (error) {
      setSending((posts) => posts.filter((post) => post.id !== id))
      toast.apiError(t('Could not send the message'), error)
      setRestore({ text, filePaths: paths, nonce: Date.now() })
      setReplying(reply ?? null)

      return
    }
    unsent.current = null
    refresh()
  }

  return (
    <FileDropZone target={dropRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ChannelTitlebar
        {...{ teamId, channelId, user, title, bot, visible, dockOpen, grip, scrollRef }}
        channel={{ detail, chat, agents, refresh }}
        leading={titlebarLeading}
        className={titlebarClassName}
        onOpenTask={canOpenTask ? (onOpenTask ?? onOpenSession) : undefined}
        onOpenNuphosLink={onOpenNuphosLink}
        onOpenComputers={onOpenAgentSettings}
      />
      <HeaderEdge className="relative flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div
              ref={scrollRef}
              className="min-h-0 flex-1 overflow-y-auto scrollbar-thin pt-8 selectable"
            >
              <ChatColumn>
                {/* A Bot already writing its first message needs no introduction. */}
                {detail &&
                  messages.length === 0 &&
                  !liveVoice.deferredCount &&
                  !preparingFirstReply &&
                  !fallbackBot && (
                    <ChannelEmptyState
                      faces={detail.faces}
                      title={title}
                      bot={Boolean(bot)}
                      banner={questions.banner}
                      onOpenEarlier={
                        earlier && bot ? () => (onOpenTask ?? onOpenSession)(bot) : undefined
                      }
                    />
                  )}
                {detail && (
                  <VisualizePromptContext.Provider value={prompt.actions}>
                    <ChannelMessages
                      {...{ messages, agents, teamId, channelId, onOpenNuphosLink, fallbackBot }}
                      events={detail.timelineEvents ?? []}
                      viewerId={user.id}
                      onOpenBot={openBot}
                      extraRows={[...questions.rows, ...approvals, ...cards]}
                      hideTyping={liveVoice.callActive}
                      voiceTranscriptHeld={liveVoice.deferredCount > 0}
                      scrolledUp={jump !== null}
                      onReply={
                        detail.readOnly
                          ? undefined
                          : (reply) => {
                              setReplying(reply)
                              focusComposer()
                            }
                      }
                    />
                  </VisualizePromptContext.Provider>
                )}
              </ChatColumn>
            </div>
            {jump && <JumpToLatestButton {...jump} />}
          </div>
          <ChatColumn>
            {/* Inset the composer past the faces on both sides. */}
            <div
              ref={setComposer}
              className="relative px-[2.375rem]"
              onKeyDown={(event) => {
                if (event.key === 'Escape' && replying && !event.defaultPrevented) setReplying(null)
              }}
            >
              <Composer
                aboveStatus={
                  replying ? (
                    <ReplyingBanner reply={replying} onCancel={setReplying} />
                  ) : (
                    bot &&
                    botOwned && <OnboardingConnectorActions {...{ teamId, channelId, bot, send }} />
                  )
                }
                onSend={send}
                onStop={() => {}}
                readOnly={detail?.readOnly === true}
                pendingSeed={prompt.seed}
                onSeedConsumed={prompt.consumed}
                draftKey={composerDraftKey(teamId, channelId)}
                dropRegisterRef={dropRef}
                mentionScope={{
                  teamId,
                  sessionId: channelId,
                  only: { agents, selfId: user.id },
                }}
                placeholder={t('Message {name}', { name: title })}
                runtimeControl={controls.runtimeControl}
                callTarget={controls.callTarget}
              />
            </div>
          </ChatColumn>
        </div>
        {bot && (
          <BotDetailsPanel
            {...{ teamId, bot, title, agents, botState, onOpenSession }}
            loading={!detail}
            owned={botOwned}
            onOpenTask={canOpenTask ? (onOpenTask ?? onOpenSession) : undefined}
            onEdited={refresh}
            onOpenLink={onOpenNuphosLink}
            onEditTrigger={(text) => setRestore({ text, nonce: Date.now() })}
            credentials={questions.credentials}
            runtime={controls.runtime}
          />
        )}
        <RuntimeMoveConfirm confirm={controls.moveConfirm} />
        {!bot && (
          <GroupBotDetails
            {...{ teamId, user, agents, refresh, named, onOpenSession, onOpenTask }}
            onOpenLink={onOpenNuphosLink}
          />
        )}
      </HeaderEdge>
    </FileDropZone>
  )
}
