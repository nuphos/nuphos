import clsx from 'clsx'
import { AlertCircle, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { createPortal } from 'react-dom'

import { ContextMenu } from '../components/ContextMenu'
import { EmptyState } from '../components/EmptyState'
import { Table } from '../components/Table'
import { useToolbarSlot } from '../hooks/useToolbarControls'
import { useWorkspaceTab } from '../hooks/useWorkspaceTab'
import { t } from '../i18n'

import { GithubSkillActions } from './skills/GithubSkillActions'
import { LocalSkillImport } from './skills/LocalSkillImport'
import { buildSkillColumns } from './skills/skillColumns'
import { SkillDetailPane } from './skills/SkillDetailPane'
import { useSkillActions } from './skills/useSkillActions'
import { useSkillMenu } from './skills/useSkillMenu'
import { useTeamSkills } from './skills/useTeamSkills'

import type { SkillScope, TeamSkillSummary } from '../api'
import type { ReactNode } from 'react'

const SCOPES: { scope: SkillScope; label: string; title: string }[] = [
  { scope: 'team', label: t('Team'), title: t('Skills shared with everyone in this team') },
  {
    scope: 'personal',
    label: t('Personal'),
    title: t(
      'Your own skills in this team. Claude Code runtimes load them on your turns in your own Bots and tasks.',
    ),
  },
]

/** Splits a translated sentence on `token` and puts `node` in its place. */
function withNode(sentence: string, token: string, node: ReactNode) {
  const [pre, post = ''] = sentence.split(token)

  return (
    <>
      {pre}
      {node}
      {post}
    </>
  )
}

type Props = {
  teamId: string
  currentUserId: string
  refreshKey: number
  filter?: string
  onCount?: (n: number) => void
  onLoading?: (loading: boolean) => void
  /** Open a fresh agent chat and auto-send the given prompt. */
  onOpenAgentChat?: (prompt: string, options?: { send?: boolean }) => void
}

export function TeamSkillsView({
  teamId,
  currentUserId,
  refreshKey,
  filter = '',
  onCount,
  onLoading,
  onOpenAgentChat,
}: Props) {
  const [scope, setScope] = useState<SkillScope>('team')
  const list = useTeamSkills({
    teamId,
    scope,
    currentUserId,
    refreshKey,
    filter,
    onCount,
    onLoading,
  })
  const {
    state,
    members,
    selectedName,
    setSelectedName,
    skillMd,
    setSkillMd,
    skillFiles,
    setSkillFiles,
    skillHistory,
    setSkillHistory,
    detailLoading,
    setDetailLoading,
    uploadKey,
    setUploadKey,
    uploading,
    setUploading,
    menu,
    setMenu,
    detailRequestRef,
    fileInputRef,
    canEdit,
    canDelete,
    canPromote,
    teamNames,
    reloadWithSkeleton,
    rows,
    selectedSkill,
  } = list
  const { loadSkillDetail, reloadDetailForName, deleteObject, deleteSkill, uploadFile } =
    useSkillActions({
      teamId,
      scope,
      filter,
      state,
      canEdit,
      canDelete,
      selectedName,
      setSelectedName,
      setSkillMd,
      setSkillFiles,
      setSkillHistory,
      setDetailLoading,
      uploadKey,
      setUploadKey,
      setUploading,
      detailRequestRef,
      fileInputRef,
      reloadWithSkeleton,
    })
  const menuItems = useSkillMenu({
    teamId,
    scope,
    menu,
    canDelete,
    canPromote,
    deleteSkill,
    onPromoted: reloadWithSkeleton,
  })

  // Drop the slot in the states below that render no list, so the controls row
  // never lingers as an empty band.
  const { isActive } = useWorkspaceTab()
  const importSlot = useToolbarSlot('right', isActive && state.kind !== 'error')
  // Reloads the list, then the given skill's pane, so its details match the new contents.
  const showSkill = (name: string | null) =>
    void reloadWithSkeleton().then(() => reloadDetailForName(name))

  if (state.kind === 'error') {
    if (state.unconfigured) {
      return (
        <EmptyState
          icon={Sparkles}
          title={t('Skills')}
          description={withNode(
            t(
              'The skills store is not configured. Set {name} and related S3 credentials on the backend to enable team-shared skills.',
            ),
            '{name}',
            <code className="px-1 py-0.5 bg-state-selected rounded">ATLAS_SKILLS_BUCKET</code>,
          )}
        />
      )
    }

    return (
      <div className="px-6 py-8 flex items-start gap-2 text-[12px] text-status-danger">
        <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" strokeWidth={1.8} />
        <span>{t('Failed to load skills: {message}', { message: state.message })}</span>
      </div>
    )
  }

  return (
    <div className="flex-1 flex min-h-0">
      {importSlot &&
        createPortal(
          <>
            {/* The same pills as the Audit log's filters: on the bare toolbar, so the
                selected one's fill is the only fill and reads as selected. */}
            <div className="flex items-center gap-1">
              {SCOPES.map((option) => (
                <button
                  key={option.scope}
                  type="button"
                  aria-pressed={scope === option.scope}
                  title={option.title}
                  onClick={() => setScope(option.scope)}
                  className={clsx(
                    'rounded-full px-2.5 py-1 text-[12px] transition-colors',
                    scope === option.scope
                      ? 'bg-surface-sunken text-main'
                      : 'text-tertiary hover:text-secondary',
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <GithubSkillActions
              teamId={teamId}
              scope={scope}
              disabled={!canEdit}
              openSkill={selectedName}
              onChanged={showSkill}
            />
            <LocalSkillImport
              teamId={teamId}
              scope={scope}
              disabled={!canEdit}
              // Open the one imported skill; several just refresh the list.
              onImported={(names) => showSkill(names.length === 1 ? (names[0] ?? null) : null)}
            />
          </>,
          importSlot,
        )}
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />
      )}
      <div
        className={clsx(
          'flex flex-col min-h-0',
          selectedSkill ? 'flex-1 min-w-0 border-r border-line-control/60' : 'flex-1 min-w-0',
        )}
      >
        {state.kind === 'ready' && rows.length === 0 && !filter.trim() ? (
          <EmptyState
            icon={Sparkles}
            title={t('Skills')}
            description={
              scope === 'personal'
                ? t(
                    "Personal skills are yours in this team. Claude Code runtimes load them on your turns in Bots and tasks you own, and never on another member's turn. A team skill with the same name is used instead. Move a skill to the team when everyone should have it.",
                  )
                : withNode(
                    t(
                      'Skills are reusable instructions that teach Nuphos how your team works. Ask Nuphos to create one, or upload skill directories under {path} to your team bucket.',
                    ),
                    '{path}',
                    <code className="px-1 py-0.5 bg-state-selected rounded">
                      skills/&lt;name&gt;/
                    </code>,
                  )
            }
            agentAction={
              scope === 'personal'
                ? undefined
                : {
                    label: t('Create a skill for me'),
                    prompt: t(
                      'Create a team skill for me — ask me what workflow or convention it should teach, then write and save it.',
                    ),
                  }
            }
            onOpenAgentChat={onOpenAgentChat}
          />
        ) : (
          <Table<TeamSkillSummary>
            loading={state.kind === 'loading'}
            rows={rows}
            rowKey={(row) => row.name}
            selectedKey={selectedName}
            onPrimaryAction={(row) => void loadSkillDetail(row)}
            onRowContextMenu={(row, event) =>
              canDelete ? setMenu({ skill: row, x: event.clientX, y: event.clientY }) : undefined
            }
            storageKey="team-skills"
            empty={t('No skills match your search.')}
            columns={buildSkillColumns(scope === 'personal' ? teamNames : undefined)}
          />
        )}
      </div>
      {selectedSkill && (
        <SkillDetailPane
          teamId={teamId}
          skill={selectedSkill}
          scope={scope}
          files={skillFiles}
          history={skillHistory}
          members={members}
          skillMd={skillMd}
          loading={detailLoading}
          uploadKey={uploadKey}
          onUploadKeyChange={setUploadKey}
          uploading={uploading}
          canEdit={canEdit}
          canDelete={canDelete}
          fileInputRef={fileInputRef}
          onUploadFile={(file) => void uploadFile(file)}
          onDeleteFile={(key) => void deleteObject(key)}
          onDeleteSkill={() => void deleteSkill(selectedSkill)}
          onClose={() => {
            setSelectedName(null)
            setSkillMd(null)
            setSkillFiles([])
            setSkillHistory(null)
          }}
        />
      )}
    </div>
  )
}
