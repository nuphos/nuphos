import { useState } from 'react'

import { Button } from '../components/ui/button'
import { t } from '../i18n'
import { AddAgentDialog } from '../views/settings/AddAgentDialog'
import { useAgentDevices } from '../views/settings/useAgentDevices'

/**
 * #4168: no computer could run a panel. `message` says which can; someone who may rent a
 * computer from Nuphos is also given the way to one.
 */
export function NoAgentNotice({ teamId, message }: { teamId: string; message: string }) {
  const [open, setOpen] = useState(false)
  const devices = useAgentDevices(() => 0, teamId, { teamId }).list

  if (devices?.boxAvailable !== true || devices.canCreateBox !== true) return <>{message}</>

  return (
    <>
      <span>{message}</span>
      <div>
        <Button size="sm" type="button" onClick={() => setOpen(true)}>
          {t('Rent a computer from Nuphos')}
        </Button>
      </div>
      {open && (
        <AddAgentDialog
          teamId={teamId}
          onClose={() => setOpen(false)}
          onBoxCreated={() => setOpen(false)}
        />
      )}
    </>
  )
}
