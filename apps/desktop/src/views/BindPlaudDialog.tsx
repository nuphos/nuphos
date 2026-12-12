import { ExternalLink as ExternalLinkIcon, LoaderCircle as LoaderCircleIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { api } from '../api'
import { CloudLogo } from '../components/CloudLogo'
import { Modal } from '../components/Modal'
import { Button } from '../components/ui/button'
import { toast } from '../components/ui/toast'
import { UiIcon } from '../components/ui/ui-icon'
import { t } from '../i18n'
import { shareFromAllowList } from '../lib/bindingShare'

import { BindShareField } from './bind-account/share-field'

import { Fill } from './bind-account/shared'
import { useResetOnKey } from './useResetOnKey'

type Props = {
  open: boolean
  teamId: string
  onClose: () => void
  onBound: () => void
}

type Phase = 'idle' | 'waiting'

export function BindPlaudDialog({ open, teamId, onClose, onBound }: Props) {
  const [shareList, setShareList] = useState<string[] | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const attemptRef = useRef<symbol | null>(null)

  // A retry dialog can unmount without ever rendering open=false. Tie the
  // pending authorization to the lifetime of the open dialog for this team.
  useEffect(() => {
    if (!open) return

    return () => {
      if (attemptRef.current === null) return
      attemptRef.current = null
      void api.atlasCancelPlaudOAuth(teamId).catch(() => {})
    }
  }, [open, teamId])

  useResetOnKey(open ? teamId : '', () => {
    if (open) setShareList(null)
    if (open) setPhase('idle')
  })

  function close() {
    onClose()
  }

  async function startInstall() {
    const attempt = Symbol('Plaud authorization')

    attemptRef.current = attempt

    setPhase('waiting')
    try {
      await api.atlasStartPlaudOAuth(teamId, shareList ? shareFromAllowList(shareList) : undefined)
      if (attempt !== attemptRef.current) return
      attemptRef.current = null
      setPhase('idle')
      onBound()
      onClose()
    } catch (e) {
      if (attempt !== attemptRef.current) return
      attemptRef.current = null
      setPhase('idle')
      toast.apiError(t('Could not connect {name}', { name: 'Plaud' }), e)
    }
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title={t('Connect {name}', { name: 'Plaud' })}
      description={t(
        'Authorize Nuphos to read your Plaud recordings so it can search them and work from their transcripts and summaries.',
      )}
      width={460}
    >
      <div className="px-5 py-5 selectable">
        {phase === 'idle' && (
          <div className="flex flex-col items-center gap-3">
            <div className="w-12 h-12 rounded-full bg-surface-sunken flex items-center justify-center">
              <CloudLogo provider="plaud" size={26} />
            </div>
            <div className="text-[12.5px] text-secondary leading-relaxed text-center max-w-[400px]">
              {t(
                "Click below to open {name} in your browser. Approve the OAuth request and you'll be redirected back automatically.",
                { name: 'Plaud' },
              )}
            </div>
          </div>
        )}

        {phase !== 'waiting' && (
          <BindShareField
            teamId={teamId}
            provider="plaud"
            value={shareList}
            onChange={setShareList}
          />
        )}

        {phase === 'waiting' && (
          <div className="flex flex-col items-center gap-4 py-3">
            <UiIcon
              size={20}
              icon={LoaderCircleIcon}
              className="w-5 h-5 text-primary animate-spin"
            />
            <div className="text-[12.5px] text-secondary text-center">
              {t('Waiting for {name}… complete the authorization in your browser.', {
                name: 'Plaud',
              })}
            </div>
            <div className="text-[11px] text-tertiary text-center max-w-[380px]">
              <Fill
                text={t(
                  'If nothing happens, make sure your browser allowed the popup and that your OS routes {scheme} URLs to this app.',
                )}
                scheme={<span className="font-mono">nuphos://</span>}
              />
            </div>
          </div>
        )}
      </div>

      <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-line-control bg-state-selected">
        <button
          onClick={close}
          className="h-8 px-3 rounded-md text-[12.5px] text-secondary hover:text-main hover:bg-state-hover"
        >
          {phase === 'waiting' ? t('Cancel') : t('Close')}
        </button>
        {phase !== 'waiting' && (
          <Button size="sm" onClick={() => void startInstall()}>
            <UiIcon size={16} icon={ExternalLinkIcon} className="w-4 h-4" />
            {t('Authorize {name}', { name: 'Plaud' })}
          </Button>
        )}
      </div>
    </Modal>
  )
}
