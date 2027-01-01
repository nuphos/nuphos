import { useState } from 'react'

import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Button } from '../../components/ui/button'
import { t } from '../../i18n'

import { vaultCard } from './VaultDevices'

import type { TeamKeyRecipient, TeamKeyStatus } from '../../types/vault'

/** Why the team key needs its next version, who gets that one, and the button that makes it. */
export function NewVersion({
  status,
  isAdmin,
  busy,
  onMake,
}: {
  status: TeamKeyStatus
  isAdmin: boolean
  busy: boolean
  onMake: () => void
}) {
  const [asking, setAsking] = useState(false)
  const { unlinked, thisRecipientId } = status
  const approved = status.recipients.filter((r) => r.state === 'approved')
  const keeps = (r: TeamKeyRecipient) => r.id === thisRecipientId || r.keeps
  const kept = approved.filter(keeps)
  const left = approved.filter((r) => !keeps(r))
  const able = unlinked ? isAdmin && kept.length > 0 : status.holds

  return (
    <div className={`${vaultCard} mb-6`}>
      <p className="text-[13px] text-warning">{t('The team key needs a new version.')}</p>
      <p className="mt-1 text-[12.5px] text-tertiary">
        {unlinked
          ? t(
              'An older version of Nuphos made the current one. From the next version on, each device checks the team key itself.',
            )
          : t(
              'A device or recovery code that was removed or replaced still has the current one. A new version closes new content to it; what it already read stays readable to it.',
            )}{' '}
        {!able &&
          (unlinked
            ? t('A team administrator makes it on a device that holds the team key.')
            : t('Do this on a device that holds the team key.'))}
      </p>
      {able && (
        <Button
          type="button"
          size="sm"
          className="mt-3"
          disabled={busy}
          onClick={() => setAsking(true)}
        >
          {t('Rotate key')}
        </Button>
      )}
      <ConfirmDialog
        open={asking}
        title={t('Make a new version of the team key?')}
        description={
          <>
            <Names label={t('These get it:')} of={kept} />
            {left.length > 0 && (
              <Names
                label={t(
                  'These do not. A device asks for access again, and a recovery code is created again:',
                )}
                of={left}
              />
            )}
          </>
        }
        confirmLabel={t('Rotate key')}
        onConfirm={onMake}
        onClose={() => setAsking(false)}
      />
    </div>
  )
}

function Names({ label, of }: { label: string; of: TeamKeyRecipient[] }) {
  return (
    <>
      <p className="mt-2">{label}</p>
      <ul className="list-disc pl-5 text-main">
        {of.map((r) => (
          <li key={r.id}>{r.name}</li>
        ))}
      </ul>
    </>
  )
}
