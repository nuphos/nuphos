import { t } from '../../i18n'
import { pausedBoxLabel } from '../../lib/agentName'
import { RuntimeSelector } from '../agent/panel/RuntimeSelector'
import { Button } from '../ui/button'

import type { useNewConversationRuntime } from '../agent/panel/useNewConversationRuntime'

export function BotImportGuide({
  teamId,
  busy,
  starting,
  kept,
  runtimes,
  server,
  onSave,
  onChoose,
  onDiscard,
}: {
  teamId: string
  busy: boolean
  /** The paused Box being resumed for the import, while the preview waits for it. */
  starting: string | null
  /** A ZIP is already chosen: the last try failed, and Retry sends the same one. */
  kept: boolean
  runtimes: ReturnType<typeof useNewConversationRuntime>
  server: string
  onSave: () => void
  onChoose: () => void
  onDiscard: () => void
}) {
  const selected = runtimes.newConversationRuntime
  // Bot chat's rule: a paused Box is picked like any agent, and using it resumes it.
  const paused = pausedBoxLabel(selected?.local)

  return (
    <>
      <section className="space-y-2">
        <h3 className="font-medium">{t('1. Prepare an export in Grok Bot')}</h3>
        <p className="text-secondary">
          {t(
            'Save this skill, add it to a temporary helper in Grok Bot, then ask it to prepare a Nuphos Bot bundle. Choose which Bots, chats and files to include. You will reconnect accounts in Nuphos.',
          )}
        </p>
        <Button variant="secondary" disabled={busy} onClick={onSave}>
          {t('Save export skill')}
        </Button>
      </section>
      <section className="space-y-2">
        <h3 className="font-medium">{t('2. Choose the destination')}</h3>
        {/* The composer's list: an agent that cannot run is marked and cannot be picked, so a
            pick always sticks (#5646 did the same for templates). */}
        <RuntimeSelector
          asField
          teamId={teamId}
          value={selected}
          options={runtimes.runtimeInstances}
          quotas={runtimes.runtimeQuotas}
          loading={runtimes.runtimeInstancesLoading}
          error={runtimes.runtimeInstancesError}
          emptyLabel={t('Choose a runtime')}
          selectDisabled={busy}
          onSelect={runtimes.selectConversationRuntime}
        />
        {paused && !busy && (
          <p className="text-secondary">
            {t('{box} is paused. It resumes when you import.', { box: paused })}
          </p>
        )}
        <p className="text-secondary">
          {t('The ZIP will be uploaded to your signed-in Nuphos server')} <strong>{server}</strong>.{' '}
          {t('Imported Bots will use')} <strong>{selected?.label ?? t('Choose a runtime')}</strong>.
        </p>
        <p className="text-xs text-tertiary">
          {t(
            'The preview expires after 30 minutes. Existing sign-ins, connector access and full chat history are not transferred.',
          )}
        </p>
      </section>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || !selected} onClick={onChoose}>
          {starting
            ? t('Starting {name}…', { name: starting })
            : busy
              ? t('Reading export…')
              : kept
                ? t('Retry')
                : t('Choose ZIP and preview')}
        </Button>
        {kept && (
          <Button variant="secondary" disabled={busy} onClick={onDiscard}>
            {t('Choose another file')}
          </Button>
        )}
      </div>
    </>
  )
}
