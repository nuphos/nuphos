import { Users } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { api } from '../api'
import { parseAtlasError } from '../api/errors'
import { useCurrentUser } from '../hooks/useCurrentUser'
import { useTeamRole } from '../hooks/useTeamRole'
import { t } from '../i18n'
import { memberDisplayName, normalizeAllowList } from '../lib/bindingAccess'
import { bindingOwner, bindingShareStatus, canEditBindingAccess } from '../lib/bindingShare'

import { PROVIDERS } from './binding-access-providers'
import { ConfirmDialog } from './ConfirmDialog'
import { Button } from './ui/button'
import { toast } from './ui/toast'

import type { BindingShareStatus } from '../lib/bindingShare'
import type { BindingAccess, TeamMember } from '../types'
import type { BindingAccessProvider } from './binding-access-providers'

export type { BindingAccessProvider } from './binding-access-providers'

/** The connector type a binding can be switched to. */
type Conversion = 'team' | 'private'

const STATUS_LABELS = {
  private: () => t('Personal connector'),
  team: () => t('Shared connector'),
  members: () => t('Shared connector (limited to chosen members)'),
}

const SWITCH_LABELS = {
  team: () => t('Switch to shared connector'),
  private: () => t('Switch to personal connector'),
}

const STATUS_DESCRIPTIONS = {
  private: (resource: string) =>
    t(
      "Only its owner can use this {resource}, including from their Bots and tasks. Team administrators can't use it either.",
      { resource },
    ),
  team: (resource: string) =>
    t(
      'Every team member except Viewers can use this {resource}, including from their Bots and tasks.',
      { resource },
    ),
  members: () =>
    t(
      'Limiting a connector to chosen members is no longer available. Switch it to a personal or shared connector.',
    ),
}

// What a member who may change it can switch to: personal to shared, shared to
// personal, and an older list of chosen members to either.
function availableConversions(
  status: BindingShareStatus,
  privateTo: string | undefined,
): Conversion[] {
  if (status === 'private') return ['team']
  if (!privateTo) return status === 'team' ? [] : ['team']

  return status === 'team' ? ['private'] : ['team', 'private']
}

/** What a switch saves, or null when no one would own the personal binding. */
function allowListFor(to: Conversion, privateTo: string | undefined): string[] | null {
  if (to === 'team') return ['*']

  return privateTo ? [privateTo] : null
}

function memberLabelById(userId: string, members: TeamMember[]): string {
  const member = members.find((item) => item.id === userId)

  return member ? memberDisplayName(member) : t('a previous team member')
}

/**
 * The loaded binding's list, who it is shared with, and who a private binding
 * belongs to: its owner, or whoever makes an unowned one private.
 */
function loadedState(access: BindingAccess | null, me: string | undefined) {
  const list = normalizeAllowList(access?.memberAllowList ?? [])

  return {
    list,
    status: bindingShareStatus(list, access?.ownerUserId),
    privateTo: bindingOwner(list, access?.ownerUserId) ?? me,
  }
}

export function BindingAccessSection({
  teamId,
  provider,
  resourceId,
  secondaryId,
  principal,
  refreshKey = 0,
  onAccessChanged,
}: {
  teamId: string
  provider: BindingAccessProvider
  resourceId: string
  /** AWS role id / GCP binding id; unused by the single-id connectors. */
  secondaryId?: string
  principal?: string
  refreshKey?: number
  onAccessChanged?: (access: BindingAccess) => void
}) {
  const config = PROVIDERS[provider]
  const [members, setMembers] = useState<TeamMember[]>([])
  const [loadedAccess, setLoadedAccess] = useState<BindingAccess | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  // The type switch waiting for confirmation, if any.
  const [confirming, setConfirming] = useState<Conversion | null>(null)
  // Hidden for members who may neither see nor change who can use it.
  const [hidden, setHidden] = useState(false)
  const me = useCurrentUser()?.id
  const isAdmin = useTeamRole(teamId) === 'ADMINISTRATOR'
  const reqRef = useRef(0)

  // A new binding starts from a loading, not-saving slate; adjusting during
  // render keeps the previous binding's sharing from flashing as if it were
  // this one's.
  const bindingKey = `${teamId}|${provider}|${resourceId}|${secondaryId ?? ''}|${String(refreshKey)}`
  const [loadingKey, setLoadingKey] = useState(bindingKey)

  if (bindingKey !== loadingKey) {
    setLoadingKey(bindingKey)
    setLoading(true)
    setSaving(false)
    setConfirming(null)
    setHidden(false)
  }

  useEffect(() => {
    const req = ++reqRef.current

    Promise.all([api.atlasListTeamMembers(teamId), config.load(teamId, resourceId, secondaryId)])
      .then(([teamMembers, access]) => {
        if (req !== reqRef.current) return
        setMembers(teamMembers)
        setLoadedAccess(access)
      })
      .catch((err: unknown) => {
        if (req !== reqRef.current) return
        setMembers([])
        setLoadedAccess(null)
        if (parseAtlasError(err).code === 'forbidden') setHidden(true)
        else toast.apiError(t('Failed to load access settings'), err)
      })
      .finally(() => {
        if (req === reqRef.current) setLoading(false)
      })

    // Bump the generation on unmount//binding change so an in-flight convert()
    // can tell it is stale — without this its response could overwrite the
    // newly-selected binding's sharing.
    return () => {
      if (req === reqRef.current) reqRef.current += 1
    }
  }, [teamId, provider, resourceId, secondaryId, refreshKey])

  const { list: loadedList, status, privateTo } = loadedState(loadedAccess, me)

  async function convert(to: Conversion) {
    const req = reqRef.current
    const memberAllowList = allowListFor(to, privateTo)

    if (!memberAllowList) return
    setSaving(true)
    try {
      const next = await config.save(teamId, resourceId, { memberAllowList }, secondaryId)

      if (req !== reqRef.current) return
      setLoadedAccess(next)
      onAccessChanged?.(next)
    } catch (err) {
      if (req !== reqRef.current) return
      toast.apiError(t('Failed to save access'), err)
    } finally {
      if (req === reqRef.current) setSaving(false)
    }
  }

  if (hidden) return null
  const canEdit =
    loadedAccess !== null && canEditBindingAccess(loadedList, loadedAccess.ownerUserId, me, isAdmin)
  const resource = config.resourceLabel
  const actions = canEdit ? availableConversions(status, privateTo) : []
  const readOnlyNote =
    status === 'private'
      ? t('Only its owner can switch it to a shared connector.')
      : t('Only team administrators can switch it to a personal connector.')
  const makePersonalCopy =
    privateTo === me
      ? t(
          'Only you will be able to use this {resource}. Other members, and their Bots and tasks, lose access to it.',
          { resource },
        )
      : t(
          'Only {name} will be able to use this {resource}. Other members, and their Bots and tasks, lose access to it.',
          { name: memberLabelById(privateTo ?? '', members), resource },
        )

  return (
    <section className="px-6 py-4 border-t border-line-control/60">
      <div className="flex items-center gap-2 mb-3">
        <Users className="w-4 h-4 text-primary" strokeWidth={1.8} />
        <h2 className="text-[13.5px] font-semibold text-main">{t('Connector type')}</h2>
        {principal && <span className="ml-auto text-[11.5px] text-tertiary">{principal}</span>}
      </div>
      {loading && (
        <div className="rounded-md border border-line-control bg-surface-canvas px-3 py-6 text-center text-[12.5px] text-tertiary">
          {t('Loading access...')}
        </div>
      )}
      {!loading && loadedAccess && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 border-y border-line-control/60 py-4">
            <div className="min-w-0 flex-1 basis-80">
              <div className="flex flex-wrap items-center gap-x-2 text-[13px] font-medium text-main">
                {STATUS_LABELS[status]()}
                {loadedAccess.ownerUserId && (
                  <span className="text-[12px] font-normal text-tertiary">
                    {t('Owner')}: {memberLabelById(loadedAccess.ownerUserId, members)}
                  </span>
                )}
              </div>
              <div className="mt-0.5 text-[12px] text-tertiary">
                {STATUS_DESCRIPTIONS[status](resource)}
              </div>
            </div>
            {actions.length > 0 && (
              <div className="flex shrink-0 items-center gap-2">
                {actions.map((to) => (
                  <Button
                    key={to}
                    size="sm"
                    type="button"
                    variant={to === 'team' && status === 'private' ? 'primary' : 'secondary'}
                    onClick={() => setConfirming(to)}
                    disabled={saving}
                  >
                    {SWITCH_LABELS[to]()}
                  </Button>
                ))}
              </div>
            )}
          </div>
          <p className="mt-3 text-[12px] text-tertiary">
            {t(
              'Bots and tasks can use this {resource} only when it is also selected for that Bot or task.',
              { resource },
            )}
            {!canEdit && ` ${readOnlyNote}`}
          </p>
          {loadedAccess.updatedBy && (
            <p className="mt-2 text-[11.5px] text-tertiary">
              {loadedAccess.updatedAt
                ? t('Last updated by {name} at {time}', {
                    name: memberLabelById(loadedAccess.updatedBy, members),
                    time: new Date(loadedAccess.updatedAt).toLocaleString(),
                  })
                : t('Last updated by {name}', {
                    name: memberLabelById(loadedAccess.updatedBy, members),
                  })}
            </p>
          )}
        </>
      )}
      <ConfirmDialog
        open={confirming !== null}
        title={
          confirming === 'private'
            ? t('Switch to personal connector?')
            : t('Switch to shared connector?')
        }
        description={
          confirming === 'private'
            ? makePersonalCopy
            : t(
                'Every team member except Viewers will be able to use this {resource}, including from their Bots and tasks. After that, only team administrators can switch it back to a personal connector.',
                { resource },
              )
        }
        confirmLabel={SWITCH_LABELS[confirming ?? 'team']()}
        destructive={confirming === 'private'}
        onConfirm={async () => {
          if (confirming) await convert(confirming)
          setConfirming(null)
        }}
        onClose={() => setConfirming(null)}
      />
    </section>
  )
}
