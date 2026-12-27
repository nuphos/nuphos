import clsx from 'clsx'
import { useState } from 'react'

import { api } from '../../api'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { useInstructions } from '../../hooks/useInstructions'
import { t } from '../../i18n'

import { InstructionCard } from './InstructionCard'
import { InstructionEditorDialog } from './InstructionEditorDialog'
import { InstructionScopeSwitch } from './InstructionScopeSwitch'
import { AdminOnlyHint, LoadFailed, SectionHeader } from './shared'
import { useAdminName } from './useAdminName'

import type { InstructionEditorTarget } from './InstructionEditorDialog'
import type { AtlasTeam } from '../../types'
import type { Instruction, InstructionScope } from '../../types/instructions'

const GROUPS: Record<
  InstructionScope,
  { title: string; headerDescription: string; description: string }
> = {
  team: {
    title: t('Team'),
    headerDescription: t(
      'Standing guidance every new Bot and task in this team follows, like CLAUDE.md or AGENTS.md. Applies to all of them, including Slack, Discord, and trigger runs.',
    ),
    description: t('Shared with everyone in this team. Injected first.'),
  },
  personal: {
    title: t('Personal'),
    headerDescription: t(
      'Your own standing guidance for your Bots and tasks in this team. Nobody else in the team sees or receives it.',
    ),
    description: t('Only apply to your own Bots and tasks. Injected after team instructions.'),
  },
}

export function InstructionsSection({
  team,
  initialScope = 'team',
}: {
  team: AtlasTeam | undefined
  initialScope?: InstructionScope
}) {
  const [scope, setScope] = useState<InstructionScope>(initialScope)
  const { listing, loading, failed, refresh } = useInstructions(team?.id)
  const admin = useAdminName(team?.id, Boolean(listing && !listing.canManageTeam))
  const [editor, setEditor] = useState<InstructionEditorTarget | null>(null)
  const [deleting, setDeleting] = useState<Instruction | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const canEdit = (target: InstructionScope) =>
    target === 'personal' || Boolean(listing?.canManageTeam)

  async function toggle(instruction: Instruction, enabled: boolean) {
    if (!team) return
    setBusyId(instruction.id)
    try {
      await api.atlasUpdateInstruction(team.id, instruction.id, { enabled })
      refresh()
    } catch (err) {
      toast.apiError(t('Couldn’t update the instruction'), err)
    } finally {
      setBusyId(null)
    }
  }

  async function switchScope(enabled: boolean) {
    if (!team) return
    try {
      await api.atlasSetInstructionScope(team.id, scope, enabled)
      refresh()
    } catch (err) {
      toast.apiError(t('Couldn’t update the instruction'), err)
    }
  }

  async function submit(draft: { title: string; content: string }) {
    if (!team || !editor || editor.kind === 'view') return
    if (editor.kind === 'create') {
      await api.atlasCreateInstruction(team.id, { scope: editor.scope, ...draft })
    } else {
      await api.atlasUpdateInstruction(team.id, editor.instruction.id, draft)
    }
    toast.success(t('Instruction saved'))
    refresh()
  }

  async function remove(instruction: Instruction) {
    if (!team) return
    try {
      await api.atlasDeleteInstruction(team.id, instruction.id)
      toast.success(t('Instruction deleted'))
      refresh()
    } catch (err) {
      toast.apiError(t('Couldn’t delete the instruction'), err)
    }
  }

  return (
    <div>
      <SectionHeader title={t('Instructions')} description={GROUPS[scope].headerDescription} />
      <div className="mb-4 flex items-center gap-1">
        {(Object.keys(GROUPS) as InstructionScope[]).map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={scope === option}
            onClick={() => setScope(option)}
            className={clsx(
              'rounded-full px-2.5 py-1 text-[12px] transition-colors',
              scope === option
                ? 'bg-surface-sunken text-main'
                : 'text-tertiary hover:text-secondary',
            )}
          >
            {GROUPS[option].title}
          </button>
        ))}
      </div>
      {loading && !listing && (
        <div aria-busy="true" className="space-y-3">
          <div className="h-16 animate-pulse rounded-xl bg-state-selected" />
          <div className="h-16 animate-pulse rounded-xl bg-state-selected" />
        </div>
      )}
      {failed && !listing && (
        <LoadFailed message={t('Couldn’t load instructions.')} onRetry={refresh} />
      )}
      {team && listing && (
        <InstructionGroup
          teamId={team.id}
          scope={scope}
          admin={admin}
          items={listing[scope]}
          editable={canEdit(scope)}
          off={listing.off?.[scope]}
          canSwitch={scope === 'personal' || team.role === 'ADMINISTRATOR'}
          onSwitch={(enabled) => void switchScope(enabled)}
          full={listing[scope].length >= listing.limits.snippetsPerScope}
          busyId={busyId}
          onAdd={() => setEditor({ kind: 'create', scope })}
          onToggle={(instruction, enabled) => void toggle(instruction, enabled)}
          onOpen={(instruction, editable) =>
            setEditor({ kind: editable ? 'edit' : 'view', instruction })
          }
          onDelete={setDeleting}
        />
      )}
      {listing && (
        <InstructionEditorDialog
          target={editor}
          limits={listing.limits}
          onClose={() => setEditor(null)}
          onSubmit={submit}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={t('Delete instruction')}
        description={t('Delete “{title}”? Tasks stop receiving it from their next turn.', {
          title: deleting?.title ?? '',
        })}
        confirmLabel={t('Delete')}
        destructive
        onConfirm={() => (deleting ? remove(deleting) : undefined)}
        onClose={() => setDeleting(null)}
      />
    </div>
  )
}

function InstructionGroup({
  teamId,
  scope,
  admin,
  items,
  editable,
  off,
  canSwitch,
  onSwitch,
  full,
  busyId,
  onAdd,
  onToggle,
  onOpen,
  onDelete,
}: {
  teamId: string
  scope: InstructionScope
  /** Who to ask when the viewer cannot edit; null until known. */
  admin: string | null
  items: Instruction[]
  editable: boolean
  /** Undefined when the backend cannot switch the scope. */
  off: boolean | undefined
  canSwitch: boolean
  onSwitch: (enabled: boolean) => void
  full: boolean
  busyId: string | null
  onAdd: () => void
  onToggle: (instruction: Instruction, enabled: boolean) => void
  onOpen: (instruction: Instruction, editable: boolean) => void
  onDelete: (instruction: Instruction) => void
}) {
  const group = GROUPS[scope]

  return (
    <section>
      <div className="mb-3 flex items-start justify-between gap-4">
        <div>
          <h2 className="text-[15px] font-semibold text-main">{group.title}</h2>
          <p className="mt-0.5 text-[12.5px] text-tertiary">
            {group.description}
            {!editable &&
              ` ${admin ? t('Ask {name} or an editor to change them.', { name: admin }) : t('Only administrators and editors can change them.')}`}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {off !== undefined && (
            <InstructionScopeSwitch
              scope={scope}
              off={off}
              disabled={!canSwitch}
              onChange={onSwitch}
            />
          )}
          {editable && (
            <Button type="button" size="sm" disabled={full} onClick={onAdd}>
              + {t('Add')}
            </Button>
          )}
        </div>
      </div>
      {off !== undefined && !canSwitch && (
        <div className="mb-3">
          <AdminOnlyHint teamId={teamId} />
        </div>
      )}
      {off && (
        <p className="mb-3 text-[12.5px] text-tertiary">
          {t('Off: saved instructions stay, but no Bot or task receives them.')}
        </p>
      )}
      {items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line-control p-6 text-sm text-tertiary">
          {editable
            ? scope === 'team'
              ? t('No team instructions yet.')
              : t('No personal instructions yet.')
            : admin
              ? t('No team instructions yet. Ask {name} to add some.', { name: admin })
              : t('No team instructions yet. Ask a team administrator to add some.')}
        </p>
      ) : (
        <div className={clsx('space-y-3', off && 'opacity-60')}>
          {items.map((instruction) => (
            <InstructionCard
              key={instruction.id}
              instruction={instruction}
              canEdit={editable}
              busy={busyId === instruction.id}
              onToggle={(enabled) => onToggle(instruction, enabled)}
              onOpen={() => onOpen(instruction, editable)}
              onDelete={() => onDelete(instruction)}
            />
          ))}
        </div>
      )}
    </section>
  )
}
