import { useEffect, useRef, useState } from 'react'

import { MenuItem } from '../../components/ui/menu'
import { useStableCallback } from '../../hooks/useStableCallback'
import { t } from '../../i18n'

import { softwareRows } from './computerSoftware'
import { ComputerSoftwareDialog } from './ComputerSoftwareDialog'

import type { useBoxSoftware } from './useBoxSoftware'

/** The menu item and the dialog it opens, for a Box's row; neither until its host reports. */
export function useComputerSoftware({
  teamId,
  label,
  runtimeId,
  software: { update, reload },
  onUpdated,
}: {
  teamId: string
  label: string
  /** Any agent on the Box; undefined while its host is away. */
  runtimeId: string | undefined
  software: ReturnType<typeof useBoxSoftware>
  /** An agent CLI's update ended. */
  onUpdated: () => void
}) {
  const [opened, setOpened] = useState(false)
  // The update of Nuphos itself, which the row asks about and follows.
  const [confirmingHost, setConfirmingHost] = useState(false)
  const rows = softwareRows(update)
  const updating = rows.some((row) => row.updating)
  const wasUpdating = useRef(false)
  const ended = useStableCallback(onUpdated)

  useEffect(() => {
    // The agent restarted on the new CLI: its models and state changed.
    if (wasUpdating.current && !updating) ended()
    wasUpdating.current = updating
  }, [updating, ended])

  const open = () => {
    // An older backend lists no software: only Nuphos can be updated.
    if (rows.length === 0) return setConfirmingHost(true)
    setOpened(true)
    void reload()
  }

  return {
    updating,
    /** Something here can be updated, or is being. */
    outdated: updating || rows.some((row) => row.updatable),
    open,
    confirmingHost,
    setConfirmingHost,
    menuItem: rows.length > 0 && <MenuItem onClick={open}>{t('Software…')}</MenuItem>,
    dialog: runtimeId && (
      <ComputerSoftwareDialog
        open={opened && rows.length > 0}
        teamId={teamId}
        runtimeId={runtimeId}
        label={label}
        rows={rows}
        reload={reload}
        onUpdateHost={() => {
          setOpened(false)
          setConfirmingHost(true)
        }}
        onClose={() => setOpened(false)}
      />
    ),
  }
}
