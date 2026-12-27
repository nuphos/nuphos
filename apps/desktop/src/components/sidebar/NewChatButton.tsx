import { Bot, Globe, LayoutTemplate, Plus, Upload, Users } from 'lucide-react'
import { useRef, useState } from 'react'

import { api } from '../../api'
import { locale, t } from '../../i18n'
import { receiveAgentAvatars } from '../../lib/agentAvatarChoices'
import { usable } from '../../lib/agentName'
import { botAvatarName, derivedBotAvatar } from '../../lib/botAvatars'
import { LocalAgentSetupCards } from '../../views/onboarding/setup/LocalAgentsStep'
import { BotIdentityFields } from '../agent/BotIdentityFields'
import { BotPersonaField } from '../agent/BotPersonaField'
import { PublicBotField } from '../agent/PublicBotField'
import { usePickableBotFaces } from '../agent/usePickableBotFaces'
import { createBotChannel } from '../channels/botChannel'
import { BotImportDialog } from '../channels/BotImportDialog'
import { BotRuntimeField } from '../channels/BotRuntimeField'
import { BotTemplateDialog } from '../channels/BotTemplateDialog'
import { BotTemplatePicker } from '../channels/BotTemplatePicker'
import { useBotRuntimeChoice } from '../channels/useBotRuntimeChoice'
import { Modal } from '../Modal'
import { Button } from '../ui/button'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu'
import { toast } from '../ui/toast'

import { BotStartIntro } from './BotStartIntro'
import { NewGroupChatDialog } from './NewGroupChatDialog'
import { PublicBotsDialog } from './PublicBotsDialog'

import type { BotAvatarBackground } from '../../lib/botAvatarBackgrounds'
import type { BotPersona } from '../agent/BotPersonaField'

/** "+" on Bots: a new Bot, with the face and name picked here, or a new group chat with its members. */
export function NewChatButton({
  teamId,
  onCreated,
  empty = false,
  visible = true,
  firstBot = false,
}: {
  teamId: string
  empty?: boolean
  visible?: boolean
  firstBot?: boolean
  onCreated: (sessionId: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [groupOpen, setGroupOpen] = useState(false)
  const [publicOpen, setPublicOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [template, setTemplate] = useState<{ id: string; version: string } | null>(null)
  const created = (sessionId: string) => {
    setOpen(false)
    onCreated(sessionId)
  }

  return (
    <>
      {empty ? (
        <BotStartIntro
          firstBot={firstBot}
          visible={visible}
          onCreate={() => setOpen(true)}
          onTemplate={() => setPickerOpen(true)}
          onImport={() => setImportOpen(true)}
        />
      ) : (
        <Menu>
          <MenuTrigger
            aria-label={t('New')}
            title={t('New')}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            className="ml-auto inline-flex h-5 w-5 items-center justify-center rounded text-tertiary hover:bg-[var(--sidebar-overlay-hover)] hover:text-secondary"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={2} />
          </MenuTrigger>
          <MenuContent>
            <MenuItem icon={<Bot className="size-3.5" />} onClick={() => setOpen(true)}>
              {t('New Bot')}
            </MenuItem>
            <MenuItem icon={<Users className="size-3.5" />} onClick={() => setGroupOpen(true)}>
              {t('New Group Chat')}
            </MenuItem>
            <MenuItem icon={<Globe className="size-3.5" />} onClick={() => setPublicOpen(true)}>
              {t('Add a public Bot')}
            </MenuItem>
            {/* The other ways to make a Bot, here rather than inside the New Bot form. */}
            <MenuItem
              icon={<LayoutTemplate className="size-3.5" />}
              onClick={() => setPickerOpen(true)}
            >
              {t('Start from a template…')}
            </MenuItem>
            <MenuItem icon={<Upload className="size-3.5" />} onClick={() => setImportOpen(true)}>
              {t('Import from Grok Bot…')}
            </MenuItem>
          </MenuContent>
        </Menu>
      )}
      {open && (
        <Modal
          open
          title={connecting ? t('Connect a runtime') : t('New Bot')}
          appearance="prompt"
          width={connecting ? 600 : 440}
          onClose={() => (connecting ? setConnecting(false) : setOpen(false))}
        >
          <div className="titlebar-no-drag px-5 pt-1 pb-5">
            {connecting && (
              <div className="space-y-4 pt-3">
                <LocalAgentSetupCards
                  teamId={teamId}
                  onCloud={() => {
                    setConnecting(false)
                    setOpen(false)
                  }}
                />
                <div className="flex justify-end">
                  <Button variant="secondary" onClick={() => setConnecting(false)}>
                    {t('Back')}
                  </Button>
                </div>
              </div>
            )}
            <div hidden={connecting}>
              <NewBotForm
                teamId={teamId}
                onCreated={created}
                onNeedRuntime={() => setConnecting(true)}
              />
            </div>
          </div>
        </Modal>
      )}
      {groupOpen && (
        <NewGroupChatDialog
          teamId={teamId}
          onClose={() => setGroupOpen(false)}
          onCreated={(sessionId) => {
            setGroupOpen(false)
            onCreated(sessionId)
          }}
        />
      )}
      {publicOpen && (
        <PublicBotsDialog
          teamId={teamId}
          title={t('Add a public Bot')}
          onClose={() => setPublicOpen(false)}
          onOpened={(sessionId) => {
            setPublicOpen(false)
            onCreated(sessionId)
          }}
        />
      )}
      {pickerOpen && (
        <BotTemplatePicker
          onClose={() => setPickerOpen(false)}
          onPick={(picked) => {
            setPickerOpen(false)
            setTemplate(picked)
          }}
        />
      )}
      {template && (
        <BotTemplateDialog
          key={template.id}
          teamId={teamId}
          template={template}
          onClose={() => setTemplate(null)}
          onOpen={onCreated}
        />
      )}
      {importOpen && (
        <BotImportDialog teamId={teamId} onClose={() => setImportOpen(false)} onOpen={onCreated} />
      )}
    </>
  )
}

/** Pick a face, type a name, and the Bot exists with exactly those. */
function NewBotForm({
  teamId,
  onCreated,
  onNeedRuntime,
}: {
  teamId: string
  onCreated: (sessionId: string) => void
  onNeedRuntime: () => void
}) {
  // The face a new Bot would get anyway, until another is picked.
  const [avatar, setAvatar] = useState(() => derivedBotAvatar(crypto.randomUUID()))
  const [background, setBackground] = useState<BotAvatarBackground>('none')
  const faces = usePickableBotFaces(teamId)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  // A new Bot is private until its maker makes it public.
  const [isPublic, setIsPublic] = useState(false)
  // Gentle by default, so a new Bot does not tease someone who has not asked for it.
  const [persona, setPersona] = useState<BotPersona>('gentle')
  const [createdBot, setCreatedBot] = useState<{
    sessionId: string
    title: string
    avatar: string
  } | null>(null)
  const channel = useRef<string | null>(null)
  const creating = useRef(false)
  // The Bot runs where a new chat would, so it is ready the moment it opens, unless another is picked.
  const runtimeChoice = useBotRuntimeChoice(teamId)
  const { runtime, loading, error: runtimeError } = runtimeChoice

  async function create() {
    const title = name.trim()

    if (!title || creating.current || loading) return
    if (runtimeError) {
      toast.apiError(t('Could not load runtimes'), runtimeError)

      return
    }
    if (!runtime || !usable(runtime) || runtime.deletion) {
      onNeedRuntime()

      return
    }
    creating.current = true
    setBusy(true)
    try {
      const startedAt = Date.now()
      const bot =
        createdBot ??
        (await api.agentCreateBot(teamId, {
          onboarding: true,
          locale,
          title,
          public: isPublic,
          persona,
          avatar: botAvatarName(avatar),
          ...(background === 'none' ? {} : { background }),
          ...(runtime
            ? { runtimeId: runtime.id, agentRuntime: runtime.provider, runtimeLabel: runtime.label }
            : {}),
        }))

      setCreatedBot(bot)
      receiveAgentAvatars([bot], startedAt)
      // A Bot is talked to in its own chat: a channel with the Bot in it.
      channel.current ??= await createBotChannel(teamId, bot.sessionId)
      await api.agentStartBotOnboarding(bot.sessionId, teamId, channel.current)
      onCreated(channel.current)
    } catch (error) {
      toast.apiError(t('Could not finish setting up the Bot. Retry to continue.'), error)
      setBusy(false)
    } finally {
      creating.current = false
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        void create()
      }}
    >
      <BotIdentityFields
        name={name}
        onNameChange={setName}
        avatar={avatar}
        onAvatarChange={setAvatar}
        background={background}
        onBackgroundChange={setBackground}
        faces={faces}
        busy={busy}
        identityLocked={Boolean(createdBot)}
        disabled={loading}
        submitLabel={createdBot ? t('Retry setup') : t('Create')}
      >
        <BotPersonaField
          value={persona}
          onChange={setPersona}
          note={t('You can change this later in the Bot settings.')}
          disabled={busy || Boolean(createdBot)}
        />
        <PublicBotField
          checked={isPublic}
          onChange={setIsPublic}
          disabled={busy || Boolean(createdBot)}
        />
        <BotRuntimeField control={runtimeChoice.control} disabled={busy || Boolean(createdBot)} />
      </BotIdentityFields>
    </form>
  )
}
