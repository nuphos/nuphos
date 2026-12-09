import { useState } from 'react'

import { api } from '../../api'
import { parseAtlasError } from '../../api/errors'
import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { useLocalRuntimeState } from '../../hooks/useLocalRuntimeState'
import { t } from '../../i18n'

import { inputClasses } from './styles'

import type { CustomAgentInput } from '../../api'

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
 * This computer's custom runtime: any program that speaks ACP, run as its owner on this computer.
 * It is signed in with its own tools, so Nuphos asks for no account and shows no usage. Only
 * this Desktop sets it; nothing of it is sent to the team.
 */
export function CustomAgentSettings() {
  const saved = useLocalRuntimeState()?.customAgent
  const [editing, setEditing] = useState(false)
  const [command, setCommand] = useState('')
  const [args, setArgs] = useState('')
  const [env, setEnv] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function edit() {
    setCommand(saved?.command ?? '')
    setArgs((saved?.args ?? []).join('\n'))
    setEnv(envText(saved?.env ?? {}))
    setError(null)
    setEditing(true)
  }

  async function save(value: CustomAgentInput | null) {
    setSaving(true)
    setError(null)
    try {
      await api.localRuntimeSetCustomAgent(value)
      setEditing(false)
      toast.success(value ? t('Custom runtime saved') : t('Custom runtime removed'))
    } catch (cause) {
      setError(parseAtlasError(cause).message)
    } finally {
      setSaving(false)
    }
  }

  if (editing)
    return (
      <form
        className="space-y-3 rounded-lg border border-line-control/70 bg-surface px-4 py-3.5"
        onSubmit={(event) => {
          event.preventDefault()
          void save({ command: command.trim(), args: lines(args), env: envOf(env) })
        }}
      >
        <div className="text-[13px] text-main">{t('Custom runtime')}</div>
        <p className="text-[12px] text-tertiary">
          {t(
            'Nuphos runs this program on this computer as you, whenever a task uses it. Set only a program you trust. It must speak ACP over stdio. It starts with an empty home folder, so pass any key it needs as an environment variable.',
          )}
        </p>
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
        {error && (
          <div role="alert" className="text-[12px] text-error">
            {error}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
            {t('Cancel')}
          </Button>
          <Button type="submit" size="sm" disabled={saving || !command.trim()}>
            {t('Save')}
          </Button>
        </div>
      </form>
    )

  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border border-line-control/70 bg-surface px-4 py-3">
      <div className="min-w-0">
        <div className="text-[13px] text-main">{t('Custom runtime')}</div>
        <div className="truncate text-[12px] text-tertiary" title={saved?.command}>
          {saved?.command ?? t('Run any ACP-compatible program as a runtime on this computer.')}
        </div>
      </div>
      <div className="flex shrink-0 gap-2">
        {saved && (
          <Button size="sm" variant="ghost" disabled={saving} onClick={() => void save(null)}>
            {t('Remove')}
          </Button>
        )}
        <Button size="sm" variant="secondary" onClick={edit}>
          {saved ? t('Edit') : t('Set up')}
        </Button>
      </div>
    </div>
  )
}
