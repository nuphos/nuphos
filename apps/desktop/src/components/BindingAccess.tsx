import clsx from 'clsx'
import { KeyRound } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { api } from '../api'
import { parseAtlasError } from '../api/errors'
import { useCurrentUser } from '../hooks/useCurrentUser'
import { useTeamRole } from '../hooks/useTeamRole'
import { t } from '../i18n'
import { memberDisplayName, normalizeAllowList } from '../lib/bindingAccess'
import { bindingShareStatus, canEditBindingAccess } from '../lib/bindingShare'

import { AllowListSelect } from './binding-access-allow-list'
import { PROVIDERS } from './binding-access-providers'
import { Button } from './ui/button'
import { toast } from './ui/toast'

import type { BindingAccessProvider } from './binding-access-providers'
import type { BindingAccess, TeamMember } from '../types'

export { AllowListSelect } from './binding-access-allow-list'
export type { BindingAccessProvider } from './binding-access-providers'

const SHARE_LABELS = {
  private: () => t('Private'),
  team: () => t('Everyone in the team'),
  members: () => t('Specific people'),
}

function memberLabelById(userId: string, members: TeamMember[]): string {
  const member = members.find((item) => item.id === userId)

  return member ? memberDisplayName(member) : t('a previous team member')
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
  const [memberAllowList, setMemberAllowList] = useState<string[]>([])
  const [loadedAccess, setLoadedAccess] = useState<BindingAccess | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  // Hidden for members who may neither see nor change the list.
  const [hidden, setHidden] = useState(false)
  const me = useCurrentUser()?.id
  const isAdmin = useTeamRole(teamId) === 'ADMINISTRATOR'
  const reqRef = useRef(0)

  // A new binding starts from a loading, not-saving slate; adjusting during
  // render keeps the previous binding's list from flashing as if it were this
  // one's.
  const bindingKey = `${teamId}|${provider}|${resourceId}|${secondaryId ?? ''}|${String(refreshKey)}`
  const [loadingKey, setLoadingKey] = useState(bindingKey)

  if (bindingKey !== loadingKey) {
    setLoadingKey(bindingKey)
    setLoading(true)
    setSaving(false)
    setHidden(false)
  }

  useEffect(() => {
    const req = ++reqRef.current

    Promise.all([api.atlasListTeamMembers(teamId), config.load(teamId, resourceId, secondaryId)])
      .then(([teamMembers, access]) => {
        if (req !== reqRef.current) return
        setMembers(teamMembers)
        setMemberAllowList(normalizeAllowList(access.memberAllowList))
        setLoadedAccess(access)
      })
      .catch((err: unknown) => {
        if (req !== reqRef.current) return
        setMembers([])
        setMemberAllowList([])
        setLoadedAccess(null)
        if (parseAtlasError(err).code === 'forbidden') setHidden(true)
        else toast.apiError(t('Failed to load access settings'), err)
      })
      .finally(() => {
        if (req === reqRef.current) setLoading(false)
      })

    // Bump the generation on unmount//binding change so an in-flight save()
    // can tell it is stale — without this its response could overwrite the
    // newly-selected binding's list, and then be saved onto that credential.
    return () => {
      if (req === reqRef.current) reqRef.current += 1
    }
  }, [teamId, provider, resourceId, secondaryId, refreshKey])

  async function save() {
    const req = reqRef.current

    setSaving(true)
    try {
      const next = await config.save(
        teamId,
        resourceId,
        { memberAllowList: normalizeAllowList(memberAllowList) },
        secondaryId,
      )

      if (req !== reqRef.current) return
      setMemberAllowList(normalizeAllowList(next.memberAllowList))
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
    loadedAccess !== null &&
    canEditBindingAccess(
      normalizeAllowList(loadedAccess.memberAllowList),
      loadedAccess.ownerUserId,
      me,
      isAdmin,
    )

  // "Specific people" with nobody picked would leave the binding usable by no one.
  const nobodySelected = normalizeAllowList(memberAllowList).length === 0

  return (
    <section className="px-6 py-4 border-t border-line-control/60">
      <div className="flex items-center gap-2 mb-3">
        <KeyRound className="w-4 h-4 text-primary" strokeWidth={1.8} />
        <h2 className="text-[13.5px] font-semibold text-main">{t('Access List')}</h2>
        {principal && <span className="ml-auto text-[11.5px] text-tertiary">{principal}</span>}
      </div>
      <p className="mb-3 text-[12px] text-tertiary">
        {t(
          "Control which team members can use this {resource}, including from their Bots and tasks. Administrators can also use it once it is shared, but never a member's private one.",
          { resource: config.resourceLabel },
        )}
      </p>
      {loadedAccess && (
        <p className="mb-3 flex gap-3 text-[12px] text-secondary">
          {loadedAccess.ownerUserId && (
            <span>
              {t('Owner')}: {memberLabelById(loadedAccess.ownerUserId, members)}
            </span>
          )}
          <span>
            {SHARE_LABELS[bindingShareStatus(memberAllowList, loadedAccess.ownerUserId)]()}
          </span>
        </p>
      )}
      {loading ? (
        <div className="rounded-md border border-line-control bg-surface-canvas px-3 py-6 text-center text-[12.5px] text-tertiary">
          {t('Loading access...')}
        </div>
      ) : !loadedAccess ? null : (
        <>
          {!canEdit && (
            <p className="mb-3 text-[12px] text-tertiary">
              {bindingShareStatus(
                normalizeAllowList(loadedAccess.memberAllowList),
                loadedAccess.ownerUserId,
              ) === 'private'
                ? t('Only its owner can change who may use it.')
                : t('Once it is shared, only team administrators can change who may use it.')}
            </p>
          )}
          <div
            className={clsx(
              'border-y border-line-control/60 divide-y divide-line-control/60',
              !canEdit && 'pointer-events-none opacity-60',
            )}
            aria-disabled={!canEdit}
          >
            <AllowListSelect
              title={t('Access')}
              subtitle={t(
                'Members allowed to use this {resource}. Their Bots and tasks can use it only when they also select it for that Bot or task.',
                { resource: config.resourceLabel },
              )}
              allowList={memberAllowList}
              members={members}
              onChange={setMemberAllowList}
            />
          </div>
          <div className="mt-3">
            <div className="flex items-center justify-between gap-3">
              <div className="text-[11.5px] text-tertiary">
                {loadedAccess.updatedBy && (
                  <>
                    {loadedAccess.updatedAt
                      ? t('Last updated by {name} at {time}', {
                          name: memberLabelById(loadedAccess.updatedBy, members),
                          time: new Date(loadedAccess.updatedAt).toLocaleString(),
                        })
                      : t('Last updated by {name}', {
                          name: memberLabelById(loadedAccess.updatedBy, members),
                        })}
                  </>
                )}
              </div>
              <Button
                size="sm"
                type="button"
                onClick={() => void save()}
                disabled={saving || !canEdit || nobodySelected}
              >
                {saving ? t('Saving...') : t('Save access')}
              </Button>
            </div>
          </div>
        </>
      )}
    </section>
  )
}
