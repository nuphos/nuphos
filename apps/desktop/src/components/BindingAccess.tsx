import { useEffect, useRef, useState } from 'react'

import { parseAtlasError } from '../api/errors'
import { useCurrentUser } from '../hooks/useCurrentUser'
import { useTeamRole } from '../hooks/useTeamRole'
import { t } from '../i18n'
import { normalizeAllowList } from '../lib/bindingAccess'
import { bindingConversions, bindingShareStatus } from '../lib/bindingShare'

import { PROVIDERS } from './binding-access-providers'
import { ConfirmDialog } from './ConfirmDialog'
import { Button } from './ui/button'
import { toast } from './ui/toast'

import type { BindingConversion } from '../lib/bindingShare'
import type { BindingAccess } from '../types'
import type { BindingAccessProvider } from './binding-access-providers'

export type { BindingAccessProvider } from './binding-access-providers'

const STATUS_LABELS = {
  private: () => t('Personal connector'),
  team: () => t('Shared connector'),
  members: () => t('Shared connector'),
  none: () => t('Not in use'),
}

const SWITCH_LABELS = {
  team: () => t('Switch to shared connector'),
  private: () => t('Switch to personal connector'),
}

const STATUS_DESCRIPTIONS = {
  private: (resource: string) =>
    t('Only you can use this {resource}, including from your Bots and tasks.', { resource }),
  team: (resource: string) =>
    t(
      'Everyone in the team except Viewers can use this {resource}, including from their Bots and tasks.',
      { resource },
    ),
  members: (resource: string) =>
    t(
      'Only some members can use this {resource}. Share it with the team so every member except Viewers can use it.',
      { resource },
    ),
  none: (resource: string) =>
    t(
      'No one can use this {resource} right now. Switch it to a shared connector, or to a personal connector that only you can use.',
      { resource },
    ),
}

const CONFIRM_DESCRIPTIONS = {
  team: (resource: string) =>
    t(
      'Everyone in the team except Viewers will be able to use this {resource}, including from their Bots and tasks. You can switch it back to a personal connector later.',
      { resource },
    ),
  private: (resource: string) =>
    t(
      'Only you will be able to use this {resource}. Other members, and their Bots and tasks, will lose access to it.',
      { resource },
    ),
}

// From Not in use no one loses access, and it was never personal to switch back to.
const CONFIRM_FROM_UNUSED = {
  team: (resource: string) =>
    t(
      'Everyone in the team except Viewers will be able to use this {resource}, including from their Bots and tasks. You can switch it to a personal connector later.',
      { resource },
    ),
  private: (resource: string) =>
    t('Only you will be able to use this {resource}, including from your Bots and tasks.', {
      resource,
    }),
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
  const [loadedAccess, setLoadedAccess] = useState<BindingAccess | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  // The type switch waiting for confirmation, if any.
  const [confirming, setConfirming] = useState<BindingConversion | null>(null)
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

    PROVIDERS[provider]
      .load(teamId, resourceId, secondaryId)
      .then((access) => {
        if (req !== reqRef.current) return
        setLoadedAccess(access)
      })
      .catch((err: unknown) => {
        if (req !== reqRef.current) return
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

  const loadedList = normalizeAllowList(loadedAccess?.memberAllowList ?? [])
  const status = bindingShareStatus(loadedList, loadedAccess?.ownerUserId)
  const actions = loadedAccess
    ? bindingConversions(loadedList, loadedAccess.ownerUserId, me, isAdmin)
    : []

  async function convert(to: BindingConversion) {
    const req = reqRef.current

    // Whoever makes it personal owns it; the backend allows no one else.
    const memberAllowList = to === 'team' ? ['*'] : me && [me]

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

  // Someone else's personal connector is theirs alone; there is nothing to show.
  const unchangeable = (status === 'private' || status === 'none') && actions.length === 0

  if (hidden || (loadedAccess && unchangeable)) return null
  const resource = config.resourceLabel

  return (
    <section className="px-6 py-4 border-t border-line-control/60">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-[13px] font-medium text-main">{t('Connector type')}</h2>
        {principal && <span className="ml-auto text-[11.5px] text-tertiary">{principal}</span>}
      </div>
      {loading && <p className="text-[12px] text-tertiary">{t('Loading access...')}</p>}
      {!loading && loadedAccess && (
        <>
          <p className="text-[13px] font-medium text-main">{STATUS_LABELS[status]()}</p>
          <p className="mt-0.5 text-[12px] text-secondary">
            {STATUS_DESCRIPTIONS[status](resource)}
          </p>
          {status === 'team' && actions.length === 0 && (
            <p className="mt-2 text-[12px] text-tertiary">
              {t('Only the member who connected it can switch it to a personal connector.')}
            </p>
          )}
          {actions.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {actions.map((to) => (
                <Button
                  key={to}
                  size="sm"
                  type="button"
                  variant="secondary"
                  onClick={() => setConfirming(to)}
                  disabled={saving}
                >
                  {SWITCH_LABELS[to]()}
                </Button>
              ))}
            </div>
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
        description={(status === 'none' ? CONFIRM_FROM_UNUSED : CONFIRM_DESCRIPTIONS)[
          confirming ?? 'team'
        ](resource)}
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
