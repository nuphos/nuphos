import { useQueryClient } from '@tanstack/react-query'
import { BadgeCheck } from 'lucide-react'
import { useRef, useState } from 'react'

import { api } from '../../api'
import { t } from '../../i18n'
import { queryKeys } from '../../lib/query/keys'
import { BotAvatarImage } from '../agent/BotAvatarImage'
import { RuntimeSelector } from '../agent/panel/RuntimeSelector'
import { useNewConversationRuntime } from '../agent/panel/useNewConversationRuntime'
import { Modal } from '../Modal'
import { Button } from '../ui/button'

import { ipcErrorMessage, useBotTemplates } from './botTemplates'
import { loadChannelAhead } from './useChannel'

import type { BotImportTarget } from '../../api/bot-import-types'

/** Whether a failed attempt may have left something behind that a retry must finish. */
async function attemptCreatedSomething(target: BotImportTarget, previewId?: string) {
  // Failing before a preview was staged (an unavailable agent, say) created nothing.
  if (!previewId) return false

  return api
    .agentGetBotImportStatus(target, previewId)
    .then((status) => status.running || status.items.some((item) => item.state !== 'pending'))
    .catch(() => true) // Unknown: keep the retry on the same runtime.
}

export function BotTemplateDialog({
  teamId,
  template,
  onClose,
  onOpen,
}: {
  teamId: string
  template: { id: string; version: string }
  onClose: () => void
  onOpen: (id: string) => void
}) {
  const client = useQueryClient()
  const runtimes = useNewConversationRuntime(teamId)
  // Starts on the agent a new chat would use, like the composer; the list changes it.
  const [runtimeId, setRuntimeId] = useState<string | null>(null)
  const selected = runtimes.runtimeInstances.find(
    (runtime) => runtime.id === (runtimeId ?? runtimes.newConversationRuntime?.id),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const attempt = useRef<{ copyId: string; target: BotImportTarget } | null>(null)
  // A retry repeats the first attempt on its runtime, so the choice is locked once the
  // attempt may have created something; a failure that created nothing unlocks it again.
  const [locked, setLocked] = useState(false)
  const running = useRef(false)
  const templates = useBotTemplates()
  const card = templates.data?.find((entry) => entry.id === template.id)

  async function add() {
    if (!card || running.current) return
    if (!attempt.current && selected) {
      attempt.current = {
        copyId: crypto.randomUUID(),
        target: { teamId, runtimeId: selected.id, agentRuntime: selected.provider },
      }
      setLocked(true)
    }
    const operation = attempt.current

    if (!operation) return
    running.current = true
    setBusy(true)
    setError('')
    // Staging a preview creates nothing; once there is one, its items say what was created.
    let previewId: string | undefined

    try {
      const { copyId, target } = operation
      const preview = await api.agentChooseBotImport(target, copyId, template)

      if (!preview) throw new Error(t('Could not load this template.'))
      previewId = preview.id
      const next =
        preview.items.some((item) => item.state === 'applied') || preview.running
          ? preview
          : await api.agentApplyBotImport(target, preview.id, {
              botKeys: preview.manifest.bots.map((bot) => bot.key),
              chatKeys: [],
              enableSchedules: false,
              scheduleActivationConfirmed: false,
            })
      const bot = next.items.find((item) => item.kind === 'bot' && item.state === 'applied')

      if (!bot)
        throw new Error(
          next.items.find((item) => item.error)?.error ?? t('The Bot is not ready yet. Try again.'),
        )
      const chatId = bot.privateChatId ?? bot.sessionId

      // A template names a built-in avatar instead of shipping an image, so the bundle
      // carries none; give the Bot the one the template shows. A failure keeps the
      // Bot's default avatar rather than failing an import that already succeeded.
      await api
        .agentSetConversationAvatar(bot.sessionId, card.avatar.replace(/\.svg$/, ''), teamId)
        .catch(() => {})

      // Opened only once the sidebar lists the Bot (with its runtime state, so its first
      // turn shows as under way) and its chat is in memory: no blank screen in between.
      await Promise.all([
        client.refetchQueries({ queryKey: queryKeys.agentSessions(teamId) }),
        loadChannelAhead(client, teamId, chatId),
      ])
      onOpen(chatId)
      onClose()
    } catch (cause) {
      setError(ipcErrorMessage(cause, t('Could not add the Bot. Try again.')))
      if (!(await attemptCreatedSomething(operation.target, previewId))) {
        // Nothing to finish on that runtime: another one can be picked and tried afresh.
        attempt.current = null
        setLocked(false)
      }
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  const idleLabel = error ? t('Retry') : t('Add Bot')
  const buttonLabel = busy ? t('Adding…') : idleLabel

  return (
    <Modal
      open
      title={t('Use this template')}
      width={420}
      onClose={() => {
        if (!running.current) onClose()
      }}
    >
      <div className="space-y-5 p-5 text-sm text-primary">
        {card ? (
          <>
            <div className="space-y-2 text-center">
              <BotAvatarImage file={card.avatar} className="mx-auto size-14 object-contain" />
              <h2 className="text-lg font-semibold">{card.name}</h2>
              <p className="flex items-center justify-center gap-1 text-xs text-secondary">
                {card.official && <BadgeCheck className="size-3.5" aria-hidden="true" />}
                {card.official
                  ? t('Official template by {author}', { author: card.author })
                  : t('By {author}', { author: card.author })}{' '}
                · {card.category}
              </p>
              <p className="text-secondary">{card.summary}</p>
            </div>
            <div className="divide-y divide-line-control rounded-xl border border-line-control">
              <details className="p-3">
                <summary className="cursor-pointer font-medium">{t('What it does')}</summary>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-secondary">
                  {card.highlights.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </details>
              {card.integrations.length > 0 ? (
                <details className="p-3">
                  <summary className="cursor-pointer font-medium">
                    {t('Integrations')} · {card.integrations.map((item) => item.name).join(', ')}
                  </summary>
                  <ul className="mt-2 space-y-1 text-secondary">
                    {card.integrations.map((item) => (
                      <li key={item.name}>
                        <span className="font-medium text-primary">{item.name}</span> (
                        {item.required ? t('Required') : t('Optional')}): {item.reason}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : (
                <p className="p-3 font-medium">
                  {t('Integrations')} · <span className="text-secondary">{t('None needed')}</span>
                </p>
              )}
            </div>
            <div className="space-y-2">
              {error && (
                <p role="alert" className="text-status-danger">
                  {error}
                </p>
              )}
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-3 gap-y-2">
                <span className="col-span-2 font-medium">
                  {t('Runtime')} <span className="text-xs text-secondary">({t('Required')})</span>
                </span>
                <RuntimeSelector
                  asField
                  teamId={teamId}
                  value={selected ?? null}
                  options={runtimes.runtimeInstances}
                  quotas={runtimes.runtimeQuotas}
                  loading={runtimes.runtimeInstancesLoading}
                  error={runtimes.runtimeInstancesError}
                  emptyLabel={t('Choose a runtime')}
                  selectDisabled={busy || locked}
                  onSelect={(id) => {
                    setRuntimeId(id)
                    setError('')
                  }}
                />
                <Button disabled={busy || (!selected && !locked)} onClick={() => void add()}>
                  {buttonLabel}
                </Button>
                {locked && !busy && error && (
                  <p className="col-span-2 text-xs text-secondary">
                    {t('Retry finishes this Bot on the same runtime.')}
                  </p>
                )}
              </div>
            </div>
          </>
        ) : templates.isPending ? (
          <p className="text-secondary">{t('Loading template…')}</p>
        ) : (
          <div className="space-y-3">
            <p role="alert">
              {templates.isError
                ? t('Could not load Bot templates.')
                : t('This template is unavailable.')}
            </p>
            {templates.isError && (
              <Button variant="secondary" onClick={() => void templates.refetch()}>
                {t('Retry')}
              </Button>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
