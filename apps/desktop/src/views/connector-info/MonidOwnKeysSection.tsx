import { KeyRound, Lock, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api'
import { BindingAccessSection } from '../../components/BindingAccess'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { useTeamRole } from '../../hooks/useTeamRole'
import { t } from '../../i18n'

import type { MonidIntegration } from '../../types'

type Props = {
  teamId: string
  integrations: MonidIntegration[]
  onConnectClick: () => void
  onAddCustomMcp: () => void
  onConnectionsChanged: () => void
}

export function MonidOwnKeysSection({
  teamId,
  integrations,
  onConnectClick,
  onAddCustomMcp,
  onConnectionsChanged,
}: Props) {
  const isAdmin = useTeamRole(teamId) === 'ADMINISTRATOR'
  const [disconnecting, setDisconnecting] = useState<MonidIntegration | null>(null)
  const [busy, setBusy] = useState(false)

  async function confirmDisconnect() {
    if (!disconnecting || busy) return
    setBusy(true)
    try {
      await api.atlasUnbindMonidIntegration(teamId, disconnecting.id)
      toast.success(t('Disconnected {name}', { name: disconnecting.label }))
      setDisconnecting(null)
      onConnectionsChanged()
    } catch (err) {
      toast.apiError(t('Could not disconnect {name}', { name: disconnecting.label }), err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="mt-8 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h2 className="text-[13.5px] font-medium text-main">{t('Your Monid API keys')}</h2>
            <span className="inline-flex items-center gap-1 rounded-full bg-surface-sunken px-2 py-0.5 text-[10.5px] font-medium text-secondary">
              <Lock className="h-2.5 w-2.5" />
              {t('Nuphos Vault')}
            </span>
          </div>
          <p className="text-[12.5px] leading-relaxed text-secondary">
            {t(
              'Connect your own Monid API key stored end-to-end encrypted in Nuphos Vault. When selected in a conversation, your own key is used instead of the included budget.',
            )}
          </p>
        </div>
        {isAdmin && integrations.length > 0 && (
          <Button size="sm" variant="secondary" onClick={onConnectClick}>
            <Plus className="mr-1 h-3.5 w-3.5" />
            {t('Connect API key')}
          </Button>
        )}
      </div>

      {integrations.length === 0 ? (
        <div className="rounded-xl border border-line-control/70 bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-[12.5px] text-secondary">
              <KeyRound className="h-4 w-4 flex-none text-tertiary" />
              <span>
                {isAdmin
                  ? t('No personal or team Monid API key connected yet.')
                  : t('No Monid API key connected yet. Ask a team administrator to connect one.')}
              </span>
            </div>
            {isAdmin && (
              <Button size="sm" onClick={onConnectClick}>
                {t('Connect API key')}
              </Button>
            )}
          </div>
          <div className="mt-3 border-t border-line-control/50 pt-3">
            <button
              type="button"
              onClick={onAddCustomMcp}
              className="text-left text-[12px] text-secondary underline underline-offset-2 transition-colors hover:text-main"
            >
              {t('Or connect with a custom MCP server')}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {integrations.map((integration) => (
            <div
              key={integration.id}
              className="rounded-xl border border-line-control/70 bg-surface p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="h-1.5 w-1.5 flex-none rounded-full bg-success" />
                    <span className="truncate text-[13.5px] font-medium text-main">
                      {integration.label}
                    </span>
                  </div>
                  <p className="font-mono text-[12px] text-tertiary">
                    {t('Vault · {name}', { name: integration.vaultItemName })}
                  </p>
                </div>
                {isAdmin && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-tertiary hover:text-error"
                    onClick={() => setDisconnecting(integration)}
                  >
                    <Trash2 className="mr-1 h-3.5 w-3.5" />
                    {t('Disconnect')}
                  </Button>
                )}
              </div>
              <div className="mt-4 border-t border-line-control/55 pt-4">
                <div className="-mx-4 -my-5 [&>section]:border-t-0">
                  <BindingAccessSection
                    teamId={teamId}
                    provider="monid"
                    resourceId={integration.id}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={disconnecting !== null}
        title={t('Disconnect {name}?', { name: disconnecting?.label ?? 'Monid' })}
        description={t(
          'This disconnects {name} from this team. The key stays in your Nuphos Vault until you delete it under Settings → Account → Vault.',
          { name: disconnecting?.label ?? 'Monid' },
        )}
        confirmLabel={t('Disconnect')}
        destructive
        onClose={() => !busy && setDisconnecting(null)}
        onConfirm={() => void confirmDisconnect()}
      />
    </section>
  )
}
