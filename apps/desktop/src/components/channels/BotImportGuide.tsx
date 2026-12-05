import { t } from '../../i18n'
import { Button } from '../ui/button'

export function BotImportGuide({
  busy,
  server,
  onSave,
  onChoose,
}: {
  busy: boolean
  server: string
  onSave: () => void
  onChoose: () => void
}) {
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
        <h3 className="font-medium">{t('2. Choose the ZIP')}</h3>
        <p className="text-secondary">
          {t('The ZIP will be uploaded to your signed-in Nuphos server')} <strong>{server}</strong>.
        </p>
        <p className="text-xs text-tertiary">
          {t(
            'The preview expires after 30 minutes. Existing sign-ins, connector access and full chat history are not transferred.',
          )}
        </p>
      </section>
      <Button disabled={busy} onClick={onChoose}>
        {busy ? t('Reading export…') : t('Choose ZIP and preview')}
      </Button>
    </>
  )
}
