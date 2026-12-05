import { Ban as BanIcon, X as XIcon } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api'
import { Button } from '../../components/ui/button'
import { IconButton } from '../../components/ui/icon-button'
import { toast } from '../../components/ui/toast'
import { UiIcon } from '../../components/ui/ui-icon'
import { t } from '../../i18n'

import { AdminOnlyHint } from './shared'
import { inputClasses } from './styles'

import type { AtlasTeam } from '../../types'

// Codex models this team's members may not use. The backend hides them from every
// model picker and refuses a turn or a switch to one.
export function BlockedCodexModelsCard({
  team,
  onTeamUpdated,
}: {
  team: AtlasTeam
  onTeamUpdated: (team: AtlasTeam) => void
}) {
  const isAdmin = team.role === 'ADMINISTRATOR'
  const blocked = team.blockedCodexModels ?? []
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)

  async function save(next: string[]) {
    if (saving || !isAdmin) return
    setSaving(true)
    try {
      onTeamUpdated(await api.atlasSetTeamBlockedCodexModels(team.id, next))
      setDraft('')
    } catch (err) {
      toast.apiError(t('Could not update blocked Codex models'), err)
    } finally {
      setSaving(false)
    }
  }

  const model = draft.trim()

  return (
    <div className="mt-10">
      <div className="mb-4">
        <h2 className="text-[15px] font-semibold text-main">{t('Blocked Codex models')}</h2>
        <p className="mt-1 text-[13px] text-tertiary">
          {t(
            "Members can't pick or run these Codex models. They are hidden from the model picker.",
          )}
        </p>
      </div>

      <div className="rounded-lg border border-line-control/70 bg-surface px-4 py-3.5">
        {blocked.length ? (
          <ul className="flex flex-col gap-1.5">
            {blocked.map((id) => (
              <li key={id} className="flex items-center gap-3">
                <UiIcon size={14} icon={BanIcon} className="w-3.5 h-3.5 text-tertiary" />
                <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-main">
                  {id}
                </span>
                {isAdmin && (
                  <IconButton
                    size="sm"
                    label={t('Unblock {model}', { model: id })}
                    icon={<XIcon />}
                    disabled={saving}
                    onClick={() => void save(blocked.filter((entry) => entry !== id))}
                  />
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[12.5px] text-tertiary">{t('All Codex models are allowed.')}</p>
        )}
        {isAdmin && (
          <form
            className="mt-3 flex gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (model && !blocked.includes(model)) void save([...blocked, model])
            }}
          >
            <input
              type="text"
              value={draft}
              maxLength={500}
              placeholder={t('Model ID, e.g. gpt-5-codex')}
              aria-label={t('Model ID to block')}
              onChange={(event) => setDraft(event.target.value)}
              className={`${inputClasses} font-mono`}
            />
            <Button size="sm" type="submit" disabled={!model || saving}>
              {t('Block')}
            </Button>
          </form>
        )}
      </div>
      {!isAdmin && <AdminOnlyHint teamId={team.id} />}
    </div>
  )
}
