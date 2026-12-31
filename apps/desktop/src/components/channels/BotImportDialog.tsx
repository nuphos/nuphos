import { useQuery } from '@tanstack/react-query'
import { MoreHorizontal } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api'
import { t } from '../../i18n'
import { Modal } from '../Modal'
import { agentSessionsQuery } from '../sidebar/agentSessions'
import { Button } from '../ui/button'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu'
import { Switch } from '../ui/Switch'
import { useBotRuntimeCard } from './BotImportRuntime'
import { ipcErrorMessage } from './botTemplates'
import { SetupReview } from './BotImportSetupReview'
import { BotImportGuide } from './BotImportGuide'
import { BotImportResults } from './BotImportResults'

import type { BotImportPreview, BotImportTarget } from '../../api/bot-import-types'

export function BotImportDialog({
  teamId,
  onClose,
  onOpen,
}: {
  teamId: string
  onClose: () => void
  onOpen: (id: string) => void
}) {
  const [preview, setPreview] = useState<BotImportPreview | null>(null)
  const [target, setTarget] = useState<BotImportTarget | null>(null)
  const [botKeys, setBotKeys] = useState<string[]>([])
  const [chatKeys, setChatKeys] = useState<string[]>([])
  const [enableSchedules, setEnableSchedules] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [readFailed, setReadFailed] = useState(false)
  const [result, setResult] = useState(false)
  const server = new URL(window.api.apiUrlSync()).host
  const runtime = useBotRuntimeCard(
    teamId,
    preview?.target.runtimeId,
    preview?.manifest.bots.some((bot) => bot.skills.length > 0 && botKeys.includes(bot.key)),
  )
  // Compared here: an end-to-end encrypted team's Bot names open only on this computer.
  const { data: chats } = useQuery({ ...agentSessionsQuery(teamId), enabled: preview !== null })

  const run = async (action: () => Promise<void>, reading = false) => {
    setBusy(true)
    setError('')
    setReadFailed(false)
    try {
      await action()
    } catch (cause) {
      setReadFailed(reading)
      setError(ipcErrorMessage(cause, t('Import could not finish. Try again.')))
    } finally {
      setBusy(false)
    }
  }

  const choose = (newCopy = false) =>
    run(async () => {
      const next = await api.agentChooseBotImport(target ?? { teamId }, newCopy)

      if (!next) return
      setPreview(next)
      setTarget({ teamId, ...next.target })
      setBotKeys(next.selection?.botKeys ?? next.manifest.bots.map((bot) => bot.key))
      setChatKeys(next.selection?.chatKeys ?? next.manifest.chats.map((chat) => chat.key))
      setEnableSchedules(next.selection?.enableSchedules ?? false)
      setResult(next.running || next.items.some((item) => item.state !== 'pending'))
    }, true)

  const apply = () =>
    run(async () => {
      if (!preview || !target) return
      const next = await api.agentApplyBotImport(target, preview.id, {
        botKeys,
        chatKeys,
        enableSchedules,
        scheduleActivationConfirmed: enableSchedules,
      })

      setPreview(next)
      setResult(true)
    })

  const bots = preview?.manifest.bots ?? []
  const selectedCount = botKeys.length + chatKeys.length
  const incomplete = preview?.items.some(
    (item) =>
      item.state !== 'applied' && (item.kind === 'bot' ? botKeys : chatKeys).includes(item.key),
  )
  let actions = (
    <Button disabled={busy || runtime.blocked} onClick={() => void choose()}>
      {busy ? t('Reading export…') : t('Choose ZIP…')}
    </Button>
  )

  if (preview && !result)
    actions = (
      <>
        <Menu>
          <MenuTrigger
            aria-label={t('More actions')}
            disabled={busy}
            render={<Button variant="ghost" size="icon-sm" className="mr-auto" />}
          >
            <MoreHorizontal className="size-4" aria-hidden="true" />
          </MenuTrigger>
          <MenuContent>
            <MenuItem
              onClick={() => {
                setPreview(null)
                setTarget(null)
              }}
            >
              {t('Choose another file')}
            </MenuItem>
            <MenuItem onClick={() => void choose(true)}>{t('Create another copy…')}</MenuItem>
          </MenuContent>
        </Menu>
        <Button disabled={busy || selectedCount === 0} onClick={() => void apply()}>
          {busy ? t('Importing…') : t('Import {n}', { n: selectedCount })}
        </Button>
      </>
    )
  else if (preview)
    actions = (
      <>
        {incomplete && (
          <Button
            variant="secondary"
            disabled={busy || preview.running}
            onClick={() => void apply()}
          >
            {t('Retry')}
          </Button>
        )}
        <Button onClick={onClose}>{t('Done')}</Button>
      </>
    )

  return (
    <Modal
      open
      title={t('Import from Grok Bot')}
      width={560}
      onClose={onClose}
      footer={
        <div className="space-y-3 border-t border-line-control px-5 py-4 text-sm">
          {/* Pinned with the actions, so a failure shows wherever the list is scrolled. */}
          {error && (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-lg border border-status-danger p-3"
            >
              <div className="min-w-0 flex-1">
                <p className="text-status-danger">{error}</p>
              </div>
              {readFailed && (
                <Button
                  variant="secondary"
                  disabled={busy || runtime.blocked}
                  onClick={() => void choose()}
                >
                  {t('Try again')}
                </Button>
              )}
            </div>
          )}
          <div className="flex items-center justify-end gap-2">{actions}</div>
        </div>
      }
    >
      <div className="space-y-4 p-5 text-sm text-primary">
        {!preview && (
          <>
            <BotImportGuide
              busy={busy}
              onSave={() => void run(() => api.agentSaveGrokExportSkill())}
            />
            {runtime.card}
            <p className="text-xs text-tertiary">
              {t(
                "Uploads to {server}. The preview expires after 30 minutes. Sign-ins, connector access and full chat history don't transfer.",
                { server },
              )}
            </p>
          </>
        )}
        {preview && !result && (
          <>
            {runtime.card}
            <div className="divide-y divide-line-control">
              {bots.map((bot) => (
                <SetupReview
                  key={bot.key}
                  preview={preview}
                  setup={bot}
                  kind="bot"
                  existing={chats}
                  summary={[
                    bot.skills.length === 1
                      ? t('1 skill')
                      : bot.skills.length && t('{count} skills', { count: bot.skills.length }),
                    bot.memories.length === 1
                      ? t('1 memory')
                      : bot.memories.length &&
                        t('{count} memories', { count: bot.memories.length }),
                    bot.files.length === 1
                      ? t('1 file')
                      : bot.files.length && t('{count} files', { count: bot.files.length }),
                  ]}
                  selected={botKeys.includes(bot.key)}
                  onSelect={(checked) =>
                    setBotKeys((keys) =>
                      checked ? [...keys, bot.key] : keys.filter((key) => key !== bot.key),
                    )
                  }
                />
              ))}
              {preview.manifest.chats.map((chat) => {
                const name = (key: string) => bots.find((bot) => bot.key === key)?.name ?? key

                return (
                  <SetupReview
                    key={chat.key}
                    preview={preview}
                    setup={chat}
                    kind="chat"
                    summary={[
                      t('Shared chat'),
                      chat.members.map(name).join(', '),
                      chat.lead ? `${t('Lead')}: ${name(chat.lead)}` : false,
                    ]}
                    selected={chatKeys.includes(chat.key)}
                    onSelect={(checked) =>
                      setChatKeys((keys) =>
                        checked ? [...keys, chat.key] : keys.filter((key) => key !== chat.key),
                      )
                    }
                  />
                )
              })}
            </div>
            {bots.some((bot) => bot.skills.length > 0 || bot.files.length > 0) && (
              <p className="text-xs text-tertiary">
                {t(
                  'Skills are added to the imported Bot, and files go to a new folder. Nothing is replaced.',
                )}
              </p>
            )}
            {/* The server starts schedules only from a Grok Bot export. */}
            {preview.manifest.source.application === 'grok-bot' &&
              [...bots, ...preview.manifest.chats].some((setup) => setup.schedules.length > 0) && (
                <div className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{t('Turn on schedules')}</p>
                    <p className="text-xs text-secondary">
                      {t('Active schedules run on their own. Off: all are created disabled.')}
                    </p>
                  </div>
                  <Switch
                    checked={enableSchedules}
                    onChange={setEnableSchedules}
                    disabled={busy}
                    label={t('Turn on schedules')}
                  />
                </div>
              )}
          </>
        )}
        {preview && result && (
          <BotImportResults
            preview={preview}
            keys={{ bot: botKeys, chat: chatKeys }}
            busy={busy}
            onRefresh={() =>
              void run(async () => {
                if (target) setPreview(await api.agentGetBotImportStatus(target, preview.id))
              })
            }
            onOpen={(id) => {
              onClose()
              onOpen(id)
            }}
          />
        )}
      </div>
    </Modal>
  )
}
