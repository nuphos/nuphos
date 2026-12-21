import { Brain as BrainIcon } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api'
import { Switch } from '../../components/ui/Switch'
import { toast } from '../../components/ui/toast'
import { UiIcon } from '../../components/ui/ui-icon'
import { t } from '../../i18n'

import { AdminOnlyHint } from './shared'

import type { AtlasTeam } from '../../types'

// Agent memory is on unless an administrator turns it off (nuphos/nuphos#7802). An end-to-end
// encrypted team has none either way, so its switch is off and locked.
export function AgentMemoryCard({
  team,
  onTeamUpdated,
}: {
  team: AtlasTeam
  onTeamUpdated: (team: AtlasTeam) => void
}) {
  const isAdmin = team.role === 'ADMINISTRATOR'
  const encrypted = team.capabilities?.cloudSearch === false
  const enabled = team.capabilities?.memory !== false
  const [saving, setSaving] = useState(false)

  async function toggle(next: boolean) {
    if (saving || !isAdmin) return
    setSaving(true)
    try {
      onTeamUpdated(await api.atlasSetTeamAgentMemory(team.id, next))
    } catch (err) {
      toast.apiError(t('Could not update agent memory'), err)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mt-10">
      <div className="mb-4">
        <h2 className="text-[15px] font-semibold text-main">{t('Agent memory')}</h2>
        <p className="mt-1 text-[13px] text-tertiary">
          {t(
            'Let agents save what they learn and recall it in later conversations. Turning it off hides what was saved from agents; nothing is deleted.',
          )}
        </p>
      </div>

      <div className="flex items-center gap-4 rounded-lg border border-line-control/70 bg-surface px-4 py-3.5">
        <UiIcon size={14} icon={BrainIcon} className="w-3.5 h-3.5 flex-shrink-0 text-tertiary" />
        <div className="min-w-0 flex-1 text-[12.5px] text-main">
          {encrypted
            ? t('Always off in an end-to-end encrypted team.')
            : enabled
              ? t('Agents remember across conversations.')
              : t('Agents have no memory in this team.')}
        </div>
        <Switch
          checked={enabled}
          disabled={!isAdmin || saving || encrypted}
          label={enabled ? t('Turn off agent memory') : t('Turn on agent memory')}
          onChange={(next) => void toggle(next)}
        />
      </div>
      {!isAdmin && <AdminOnlyHint teamId={team.id} />}
    </div>
  )
}
