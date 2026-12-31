import { useState } from 'react'

import { api } from '../../api'
import { parseAtlasError } from '../../api/errors'
import { Modal } from '../../components/Modal'
import { Button } from '../../components/ui/button'
import { INLINE_LINK } from '../../components/ui/inline-link'
import { Switch } from '../../components/ui/Switch'
import { toast } from '../../components/ui/toast'
import { useLocalRuntimeState } from '../../hooks/useLocalRuntimeState'
import { t } from '../../i18n'

import { inputClasses } from './styles'

import type { CustomAgentInput } from '../../api'

const DOCS_URL = 'https://docs.nuphos.ai/agent/custom-acp'

const lines = (text: string) => text.split('\n').filter((line) => line.trim())

/** One `NAME=value` per line, the value being everything after the first `=`. */
function envOf(text: string): Record<string, string> {
  return Object.fromEntries(
    lines(text).map((line) => {
      const at = line.indexOf('=')

      return at < 0 ? [line.trim(), ''] : [line.slice(0, at).trim(), line.slice(at + 1)]
    }),
  )
}

const envText = (env: Record<string, string>) =>
  Object.entries(env)
    .map(([name, value]) => `${name}=${value}`)
    .join('\n')

/**
 * This computer's custom ACP agent: any program that speaks ACP, run as its owner on this computer.
 * It is signed in with its own tools, so Nuphos asks for no account and shows no usage. It is
 * set here, or from the owner's other devices once they allow that here; the team never sees it.
 */
export function CustomAgentDialog({ onClose }: { onClose: () => void }) {
  const state = useLocalRuntimeState()
  const saved = state?.customAgent
  const [command, setCommand] = useState(saved?.command ?? '')
  const [args, setArgs] = useState((saved?.args ?? []).join('\n'))
  const [env, setEnv] = useState(envText(saved?.env ?? {}))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function save(value: CustomAgentInput | null) {
    setSaving(true)
    setError(null)
    try {
      await api.localRuntimeSetCustomAgent(value)
      onClose()
      toast.success(value ? t('Custom ACP saved') : t('Custom ACP removed'))
    } catch (cause) {
      setError(parseAtlasError(cause).message)
    } finally {
      setSaving(false)
    }
  }

  async function allowRemote(allowed: boolean) {
    setError(null)
    try {
      await api.localRuntimeAllowRemoteCustomAgent(allowed)
    } catch (cause) {
      setError(parseAtlasError(cause).message)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t('Custom ACP')}
      description={t(
        'Nuphos runs this program on this computer as you, whenever a task uses it. Set only a program you trust. It must speak ACP over stdio. It starts with an empty home folder, so pass any key it needs as an environment variable.',
      )}
    >
      <form
        className="space-y-3 p-5"
        onSubmit={(event) => {
          event.preventDefault()
          void save({ command: command.trim(), args: lines(args), env: envOf(env) })
        }}
      >
        <button
          type="button"
          className={`${INLINE_LINK} text-[12px]`}
          onClick={() => void api.appOpenExternal(DOCS_URL)}
        >
          {t('What to enter in each field')}
        </button>
        <label className="block space-y-1 text-[12px] text-secondary">
          {t('Command (absolute path)')}
          <input
            className={inputClasses}
            value={command}
            placeholder="/usr/local/bin/my-agent"
            onChange={(event) => setCommand(event.target.value)}
          />
        </label>
        <label className="block space-y-1 text-[12px] text-secondary">
          {t('Arguments (one per line)')}
          <textarea
            className={inputClasses}
            rows={2}
            value={args}
            onChange={(event) => setArgs(event.target.value)}
          />
        </label>
        <label className="block space-y-1 text-[12px] text-secondary">
          {t('Environment (NAME=value, one per line)')}
          <textarea
            className={inputClasses}
            rows={2}
            value={env}
            onChange={(event) => setEnv(event.target.value)}
          />
        </label>
        <div className="flex items-start justify-between gap-3 border-t border-line-control pt-3">
          <div className="min-w-0">
            <div className="text-[12px] text-primary">
              {t('Allow adding from your other devices')}
            </div>
            <div className="mt-0.5 text-[11px] text-tertiary">
              {t(
                'You can then add a Custom ACP to this computer from the Nuphos app on your phone. Only you can, and only while none is set.',
              )}
            </div>
          </div>
          <Switch
            checked={state?.customAgentRemote ?? false}
            disabled={!state}
            label={t('Allow adding from your other devices')}
            onChange={(next) => void allowRemote(next)}
          />
        </div>
        {error && (
          <div role="alert" className="text-[12px] text-error">
            {error}
          </div>
        )}
        <div className="flex justify-end gap-2">
          {saved && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => void save(null)}
            >
              {t('Remove')}
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button type="submit" size="sm" disabled={saving || !command.trim()}>
            {t('Save')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
