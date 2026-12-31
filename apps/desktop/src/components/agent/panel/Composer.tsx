import clsx from 'clsx'
import { useState } from 'react'

import { t } from '../../../i18n'
import { runtimeAllows } from '../../../lib/runtimeExecution'
import { CallBar } from '../../live-voice/CallBar'

import { AttachmentChips } from './composerAttachments'
import { ComposerEditor, ComposerTools } from './composerControls'
import { BypassControlMenu, ComposerAttachmentMenu } from './composerMenus'
import { ComposerOverlays } from './ComposerOverlays'
import { ComposerSendControls } from './ComposerSendControls'
import { CredentialSelectorButton } from './CredentialSelectorButton'
import { currentModel } from './creditNotice'
import { ModelSelector } from './ModelSelector'
import { runtimeSendRefusal } from './queuedAutoSend'
import { ReadOnlyConversationNotice } from './ReadOnlyNotice'
import { runtimeControlSendBlock, shouldSwitchAgent } from './runtimeControlSignOut'
import { RuntimeSelector } from './RuntimeSelector'
import { useComposerActions } from './useComposerActions'
import { useComposerDraft } from './useComposerDraft'
import { useComposerMentions } from './useComposerMentions'
import { useComposerSlashCommands } from './useComposerSlashCommands'
import { useComposerState } from './useComposerState'
import { useSessionConfig } from './useSessionConfig'

import type { AgentConversation, AgentSlackThread, LocalAgentSessionInfo } from '../../../api'
import type { RuntimeExecution } from '../../../lib/runtimeExecution'
import type { CallTarget } from '../../live-voice/CallButton'
import type { ComposerSend } from './composerMentionChips'
import type { ComposerRecall } from './composerRecall'
import type { CredentialSelectorControl } from './credentialSections'
import type { AgentPromptSeed } from './model'
import type { RuntimeControl } from './RuntimeSelector'
import type { ModelSession } from './useSessionConfig'
import type { ViewOnlyNotice } from './viewOnlyNotice'
import type { ReactNode } from 'react'

export function Composer({
  variant = 'compact',
  newChat = false,
  onSend,
  onStop,
  canStop,
  runtimeState,
  executing = false,
  readOnly = false,
  readOnlyNotice,
  activitySource,
  slackThread,
  credentialSelector,
  runtimeControl,
  modelSession,
  callTarget,
  newConversationModelControl,
  bypassControl,
  pendingSeed,
  onSeedConsumed,
  autoFocus = false,
  sidebar = false,
  dropRegisterRef,
  draftKey,
  onImportSession,
  mentionScope,
  placeholder,
  promptSuggestion,
  recall,
  agentMenu,
  queued,
  aboveStatus,
}: {
  variant?: 'compact' | 'hero'
  newChat?: boolean // a new chat fixes an unusable agent by picking another
  onSend: ComposerSend
  onStop: () => void
  /** Something is ahead of this person (canStopTurn); without it, what the runtime can cancel. */
  canStop?: boolean
  runtimeState?: RuntimeExecution
  executing?: boolean
  readOnly?: boolean
  /** While `readOnly`: the viewer's way on, beside the read-only copy. */
  readOnlyNotice?: ViewOnlyNotice
  activitySource?: AgentConversation['activitySource']
  slackThread?: AgentSlackThread | null
  credentialSelector?: CredentialSelectorControl
  runtimeControl?: RuntimeControl
  modelSession?: ModelSession
  callTarget?: CallTarget
  /** Model settings for a conversation that does not exist yet. */
  newConversationModelControl?: ReactNode
  /** Auto Mode ↔ Bypass Permissions picker; absent while the conversation has no session. */
  bypassControl?: { active: boolean | undefined; onSelect: (bypass: boolean) => void }
  pendingSeed?: AgentPromptSeed | null
  onSeedConsumed?: () => void
  autoFocus?: boolean
  /** Docked sidebar variant: matches the left content card's larger radius. */
  sidebar?: boolean
  // Panel-level drag-and-drop: the whole chat panel is the drop zone, and the composer publishes
  // its attach handler here so the panel routes a drop to whichever composer is visible.
  dropRegisterRef?: { current: ((dt: DataTransfer) => void) | null }
  /** Where this composer's unsent text is kept; see composerDraftKey. */
  draftKey?: string
  /** Continue a local Claude Code / Codex session on the selected agent. Only
   *  the new-conversation composer has one; elsewhere the session list keeps
   *  attaching the log as a file. */
  onImportSession?: (session: LocalAgentSessionInfo, withChildren?: boolean) => void
  /** Turns on @teammate mentions; with a session, mentioned outsiders get an
   *  invite prompt after sending. */
  mentionScope?: Parameters<typeof useComposerMentions>[2]
  placeholder?: string
  promptSuggestion?: string | null
  recall?: ComposerRecall
  agentMenu?: [boolean, (open: boolean) => void] // the panel's, for a failed turn's Switch runtime
  queued?: ReactNode // what waits to send: under the banners above the composer, not behind them
} & Pick<Parameters<typeof ComposerOverlays>[0], 'aboveStatus'>) {
  // A transport never authorizes execution or a client-owned follow-up queue.
  const streaming = false
  // Queued and sent later, not refused, unless it never will be (an outdated runtime): say why.
  const runtimeSendBlock = runtimeSendRefusal(runtimeState)
  const runtimeCanCancel = canStop ?? runtimeAllows(runtimeState, 'cancel')
  const modelControl = useSessionConfig(
    modelSession,
    runtimeState ? !runtimeAllows(runtimeState, 'send') : streaming,
    true,
  )
  const hero = variant === 'hero'
  const model = runtimeControl?.model ?? currentModel(modelControl.data) // a new chat's is the control's
  const agentSendBlock = runtimeControlSendBlock(runtimeControl)
  const ownAgentMenu = useState(false) // the banner can open it
  const [agentMenuOpen, setAgentMenuOpen] = agentMenu ?? ownAgentMenu
  const switchAgent =
    newChat || (!runtimeControl?.statusOnly && shouldSwitchAgent(runtimeControl))
      ? () => setAgentMenuOpen(true)
      : undefined
  const sendBlocked = Boolean(runtimeSendBlock ?? agentSendBlock) || modelControl.saving
  const state = useComposerState({
    hero,
    readOnly,
    streaming,
    autoFocus,
    focusKey: draftKey,
    promptSuggestion,
    placeholder,
  })

  useComposerDraft(state, readOnly ? undefined : draftKey)
  const mentions = useComposerMentions(state.ref, state.syncEmpty, mentionScope, credentialSelector)
  const slash = useComposerSlashCommands(
    state.ref,
    state.composingRef,
    state.syncEmpty,
    modelSession && modelControl.data?.status !== 'unsupported'
      ? () => modelControl.setOpen(true)
      : undefined,
    { commands: runtimeState?.commands, runtimeId: runtimeControl?.value?.id },
  )
  const send: ComposerSend = (text, paths, people, options) =>
    onSend(text, paths, people, { ...options, imageThumbs: state.imageThumbs })
  const actions = useComposerActions(state, {
    draftKey,
    sendBlocked,
    readOnly,
    streaming,
    onSend: mentions.wrapSend(slash.wrapSend(modelControl.wrapSend(send))),
    pendingSeed,
    onSeedConsumed,
    dropRegisterRef,
    recall,
  })
  const { filePaths, isEmpty } = state
  const call = callTarget ?? modelSession
  const canSteer = runtimeAllows(runtimeState, 'steer') && !runtimeAllows(runtimeState, 'reply')
  const { pastes } = actions
  const empty = isEmpty && !filePaths.length && !pastes.items.length
  const sendDisabled = sendBlocked || empty || streaming || readOnly || pastes.failed

  // Its width and side clearance are the ChatColumn's it sits in. Docked, its bottom gap
  // matches the content card's own (`pb-2` on the main pane) so the two columns end on the
  // same line. The hero always keeps room for the agent-status banner above the greeting.
  return (
    <div className={hero ? 'pt-5' : sidebar ? 'pb-2' : 'pb-3'}>
      <div className="relative w-full">
        {call && <CallBar sessionId={call.sessionId} />}
        {queued}
        <ComposerOverlays
          {...{ aboveStatus, readOnly, runtimeControl, hero, switchAgent, model }}
          inFlow={Boolean(queued)}
        />
        <div
          className={clsx(
            'relative',
            // Both variants use an opaque input surface; compact keeps the in-conversation spacing.
            'surface-raised composer-surface bg-composer',
            hero
              ? 'rounded-[24px] px-5 pt-4 pb-3'
              : clsx(
                  'px-3 pt-2.5 pb-2',
                  // Docked, it reads as part of the same surface as the content card beside it, so
                  // it takes that card's corner exactly: `rounded-lg`, and the plain round shape
                  // too. `surface-raised` would otherwise curve it as a squircle, which at the same
                  // radius starts bending further from the corner and reads as the larger of the
                  // two. Page mode sits between that and the hero.
                  sidebar ? 'rounded-lg [corner-shape:round]' : 'rounded-[14px]',
                ),
          )}
        >
          {mentions.ui}
          {slash.ui}
          <AttachmentChips state={state} pastes={pastes} />
          {readOnly ? (
            <ReadOnlyConversationNotice
              activitySource={activitySource}
              slackThread={slackThread}
              action={readOnlyNotice?.action}
              secondary={readOnlyNotice?.secondary}
            />
          ) : (
            <ComposerEditor
              hero={hero}
              streaming={streaming}
              hasEditorContent={state.hasEditorContent}
              canCompleteSuggestion={state.canCompleteSuggestion}
              displayedPlaceholder={state.displayedPlaceholder}
              placeholderRef={state.placeholderRef}
              editorRef={state.ref}
              onInput={() => {
                pastes.edited()
                state.syncEmpty()
                mentions.onInput()
                slash.onInput()
              }}
              onKeyDown={(e) => {
                if (!slash.onKeyDown(e) && !mentions.onKeyDown(e)) actions.onKeyDown(e)
              }}
              onPaste={actions.onPaste}
              onCompositionStart={state.onCompositionStart}
              onCompositionEnd={() => {
                state.onCompositionEnd()
                slash.onInput()
              }}
            />
          )}
          <div className="@container flex items-start gap-1 mt-1 min-w-0 @[320px]:gap-2">
            <ComposerTools>
              <ComposerAttachmentMenu
                open={state.attachmentMenuOpen}
                onOpenChange={state.setAttachmentMenuOpen}
                readOnly={readOnly}
                hero={hero}
                localSessionsBySource={state.localSessionsBySource}
                localSessionsLoading={state.localSessionsLoading}
                localSessionsError={state.localSessionsError}
                onOpenSource={actions.ensureLocalSessions}
                onAttachSession={actions.attachSession}
                onImportSession={onImportSession}
                onSelectAttachment={actions.selectAttachment}
                onSelectFolderAttachment={actions.selectFolderAttachment}
              />
              {credentialSelector && (
                <CredentialSelectorButton {...credentialSelector} hero={hero} personalIdentity />
              )}
              {bypassControl && <BypassControlMenu bypassControl={bypassControl} hero={hero} />}
              {runtimeControl && !runtimeControl.statusOnly && (
                <RuntimeSelector
                  {...{ ...runtimeControl, model, hero }}
                  menuOpen={agentMenuOpen}
                  onMenuOpenChange={setAgentMenuOpen}
                />
              )}
            </ComposerTools>
            {modelSession ? (
              <ModelSelector control={modelControl} disabled={readOnly} hero={hero} />
            ) : (
              newConversationModelControl
            )}
            <ComposerSendControls
              runtimeCanCancel={runtimeCanCancel}
              canSteer={canSteer}
              executing={executing}
              hero={hero}
              readOnly={readOnly}
              slackThread={slackThread}
              hasQueueablePayload={!empty}
              preparing={pastes.waiting}
              sendDisabled={sendDisabled}
              sendBlockedReason={
                pastes.failed ? t('Could not attach files') : (agentSendBlock ?? runtimeSendBlock)
              }
              onConnectAgent={runtimeControl?.onConnectAgent}
              onSubmit={() => actions.submit()}
              onQueue={() => actions.submit('queue')}
              onStop={onStop}
              voice={{ editor: state.ref, teamId: mentionScope?.teamId, call }}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
