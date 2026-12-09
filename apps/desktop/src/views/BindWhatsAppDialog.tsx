import { useEffect, useState } from 'react'

import { api } from '../api'
import { Modal } from '../components/Modal'
import { Button } from '../components/ui/button'
import { toast } from '../components/ui/toast'
import { t } from '../i18n'

import type { WhatsAppStatus } from '../api/window-team'

type Props = {
  teamId: string
  onClose: () => void
}

export function BindWhatsAppDialog({ teamId, onClose }: Props) {
  const [status, setStatus] = useState<WhatsAppStatus | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [loadFailed, setLoadFailed] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false

    api
      .atlasGetWhatsAppStatus(teamId)
      .then((next) => !cancelled && setStatus(next))
      .catch((cause: unknown) => {
        if (cancelled) return
        setLoadFailed(true)
        toast.apiError(t('Could not load {name} setup details', { name: 'WhatsApp' }), cause)
      })

    return () => {
      cancelled = true
    }
  }, [teamId])

  function close() {
    if (!busy) onClose()
  }

  async function connect() {
    const key = apiKey.trim()

    if (!key) return toast.error(t('An API key is required.'))
    setBusy(true)
    try {
      await api.atlasConnectWhatsApp(teamId, key)
      setApiKey('')
      setStatus({ connected: true, invalid: false })
    } catch (cause) {
      toast.apiError(t('Could not connect {name}', { name: 'WhatsApp' }), cause, {
        fallback: t('Check the API key and your connection, then try again.'),
      })
    } finally {
      setBusy(false)
    }
  }

  async function disconnect() {
    setBusy(true)
    try {
      await api.atlasDisconnectWhatsApp(teamId)
      setStatus({ connected: false, invalid: false })
    } catch (cause) {
      toast.apiError(t('Could not disconnect {name}', { name: 'WhatsApp' }), cause)
    } finally {
      setBusy(false)
    }
  }

  const label = loadFailed ? t('Unknown') : statusLabel(status)

  return (
    <Modal open onClose={close} title={t('Connect {name}', { name: 'WhatsApp' })} width={500}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void connect()
        }}
      >
        <div className="px-5 py-4 space-y-3 text-[13px]">
          <p className="text-secondary text-[12.5px] leading-relaxed">
            {t(
              'Chat with Nuphos from your own WhatsApp. Only you can use it, and messages are not end-to-end encrypted. The key is stored encrypted on the server.',
            )}
          </p>
          <div className="text-[12.5px]" data-testid="whatsapp-status">
            {t('Status')}: <span className="text-main">{label}</span>
          </div>
          <label className="block">
            <div className="text-[12px] text-secondary mb-1">{t('API key')}</div>
            <input
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              type="password"
              autoComplete="off"
              autoFocus
              className="w-full px-2.5 py-1.5 rounded-md bg-surface border border-line-control text-main outline-none focus:border-line-focus font-mono text-[12.5px]"
            />
          </label>
        </div>
        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-line-control">
          {status?.connected && (
            <button
              type="button"
              onClick={() => void disconnect()}
              disabled={busy}
              className="px-3 py-1.5 rounded-md text-secondary hover:text-main text-[12.5px] disabled:opacity-50"
            >
              {t('Disconnect')}
            </button>
          )}
          <Button size="sm" type="submit" disabled={busy}>
            {status?.connected ? t('Reconnect') : t('Connect')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function statusLabel(status: WhatsAppStatus | null): string {
  if (!status) return t('Checking…')
  if (status.invalid) return t('API key rejected. Paste a new key to reconnect.')

  return status.connected ? t('Connected') : t('Not connected')
}
