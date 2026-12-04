import { t } from '../../i18n'
import { RuntimeSelector } from '../agent/panel/RuntimeSelector'
import { Button } from '../ui/button'

import type { useNewConversationRuntime } from '../agent/panel/useNewConversationRuntime'

export function BotImportGuide({
  teamId,
  busy,
  runtimes,
  server,
  onSave,
  onChoose,
}: {
  teamId: string
  busy: boolean
  runtimes: ReturnType<typeof useNewConversationRuntime>
  server: string
  onSave: () => void
  onChoose: () => void
}) {
  const selected = runtimes.newConversationRuntime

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
      <Button disabled={busy || !selected} onClick={onChoose}>
        {busy ? t('Reading export…') : t('Choose ZIP and preview')}
      </Button>
    </>
  )
}
