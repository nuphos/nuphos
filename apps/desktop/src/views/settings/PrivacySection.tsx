import { useState } from 'react'

import { api } from '../../api'
import { Switch } from '../../components/ui/Switch'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'

import { SectionHeader } from './shared'

export function PrivacySection() {
  const [send, setSend] = useState(() => api.sendDiagnostics())
  const [saving, setSaving] = useState(false)

  const save = async (next: boolean) => {
    setSaving(true)
    try {
      setSend(await api.setSendDiagnostics(next))
    } catch (err) {
      toast.apiError(t('Could not save privacy settings'), err)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div>
      <SectionHeader
        title={t('Privacy')}
        description={t('Choose what this computer shares with Nuphos.')}
      />
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-[13px] font-medium text-main">
            {t('Send crash reports and usage data')}
          </div>
          <p className="mt-1 text-[12px] text-tertiary">
            {t(
              'Off unless you turn it on. Helps us find and fix problems. Crash reports include the app version, system details and a memory snapshot of the app when it crashed, which can contain its environment variables and fragments of on-screen content. Usage data covers how features are used. Crash reports are deleted 7 days after they are received. Turning this off stops both right away; after you turn it on, crash reports start once Nuphos restarts. Saved on this computer. The default only stops what this app sends; if you turn it off yourself, Nuphos servers also stop usage analytics for your account.',
            )}
          </p>
        </div>
        <Switch
          label={t('Send crash reports and usage data')}
          checked={send}
          disabled={saving}
          onChange={(next) => void save(next)}
        />
      </div>
    </div>
  )
}
