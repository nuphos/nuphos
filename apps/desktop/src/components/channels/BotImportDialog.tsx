import { MoreHorizontal } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api'
import { t } from '../../i18n'
import { Modal } from '../Modal'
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
  const runtime = useBotRuntimeCard(teamId, preview?.target.runtimeId)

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

  return (
    <Modal open title={t('Import from Grok Bot')} width={680} onClose={onClose}>
      <div className="space-y-5 p-5 text-sm text-primary">
        <p className="text-secondary">
          {t(
            'Bring your Bots, shared chats and working context into Nuphos. Review everything before creating anything.',
          )}
        </p>
        {error && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-lg border border-status-danger p-3"
          >
            <div className="min-w-0 flex-1">
              {readFailed && (
                <p className="font-medium text-status-danger">{t("Couldn't read the ZIP")}</p>
              )}
              <p className={readFailed ? 'text-secondary' : 'text-status-danger'}>{error}</p>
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
        {!preview && (
          <BotImportGuide
            busy={busy}
            blocked={runtime.blocked}
            runtime={runtime.card}
            server={server}
            onSave={() => void run(() => api.agentSaveGrokExportSkill())}
            onChoose={() => void choose()}
          />
        )}
        {preview && !result && (
          <>
            <div className="rounded-lg border border-line-control p-3">
              <p className="font-medium">{t('Review before importing')}</p>
              <p className="text-xs text-tertiary">
                {t(
                  'Previously completed items are kept. Retry finishes incomplete items; creating another copy is a separate choice.',
                )}
              </p>
            </div>
            {runtime.card}
            <div className="max-h-[45vh] space-y-3 overflow-y-auto">
              {preview.manifest.bots.map((bot) => (
                <SetupReview
                  key={bot.key}
                  setup={bot}
                  selected={botKeys.includes(bot.key)}
                  onSelect={(checked) =>
                    setBotKeys((keys) =>
                      checked ? [...keys, bot.key] : keys.filter((key) => key !== bot.key),
                    )
                  }
                >
                  {preview.avatars?.[bot.key] && (
                    <img
                      src={preview.avatars[bot.key]}
                      width={48}
                      height={48}
                      alt={bot.name}
                      className="rounded-full"
                    />
                  )}
                  <p className="text-secondary">
                    {[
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
                    ]
                      .filter(Boolean)
                      .join(' · ') || t('Instructions only')}
                  </p>
                  {bot.skills.length > 0 && (
                    <p className="text-xs text-tertiary">
                      {t(
                        'Skills are added to your personal library under imported names; they do not replace team skills.',
                      )}
                    </p>
                  )}
                  {bot.files.length > 0 && (
                    <p className="text-xs text-tertiary">
                      {t(
                        'Files are copied through the transfer store into a separate imported folder for this Bot. Existing files are never replaced.',
                      )}
                    </p>
                  )}
                </SetupReview>
              ))}
              {preview.manifest.chats.map((chat) => (
                <SetupReview
                  key={chat.key}
                  setup={chat}
                  selected={chatKeys.includes(chat.key)}
                  onSelect={(checked) =>
                    setChatKeys((keys) =>
                      checked ? [...keys, chat.key] : keys.filter((key) => key !== chat.key),
                    )
                  }
                >
                  <p className="text-secondary">
                    {t('Shared chat')} ·{' '}
                    {chat.members
                      .map(
                        (key) => preview.manifest.bots.find((bot) => bot.key === key)?.name ?? key,
                      )
                      .join(', ')}
                  </p>
                  {chat.lead && (
                    <p className="text-secondary">
                      {t('Lead')}:{' '}
                      {preview.manifest.bots.find((bot) => bot.key === chat.lead)?.name}
                    </p>
                  )}
                </SetupReview>
              ))}
            </div>
            {[...preview.manifest.bots, ...preview.manifest.chats].some(
              (setup) => setup.schedules.length > 0,
            ) && (
              <div className="flex items-start gap-3 rounded-lg border border-line-control p-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{t('Turn on schedules')}</p>
                  <p className="text-secondary">
                    {t(
                      'Schedules marked active in this preview can run on their own. Left off, they are created disabled.',
                    )}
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
            <div className="flex items-center justify-end gap-2">
              <Menu>
                <MenuTrigger
                  aria-label={t('More actions')}
                  disabled={busy}
                  render={<Button variant="ghost" size="icon-sm" />}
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
              <Button
                disabled={busy || botKeys.length + chatKeys.length === 0}
                onClick={() => void apply()}
              >
                {busy
                  ? t('Importing…')
                  : t('Import {n} selected', { n: botKeys.length + chatKeys.length })}
              </Button>
            </div>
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
            onRetry={() => void apply()}
            onOpen={(id) => {
              onClose()
              onOpen(id)
            }}
            onDone={onClose}
          />
        )}
      </div>
    </Modal>
  )
}
