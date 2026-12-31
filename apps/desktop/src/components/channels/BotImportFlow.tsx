import { useState } from 'react'

import { BotImportDialog } from './BotImportDialog'
import { BotImportSourcePicker } from './BotImportSourcePicker'

import type { BotImportSource } from '../../api/bot-import-types'

/** Pick the app, then import from it. */
export function BotImportFlow({
  teamId,
  onClose,
  onOpen,
}: {
  teamId: string
  onClose: () => void
  onOpen: (id: string) => void
}) {
  const [source, setSource] = useState<BotImportSource | null>(null)

  if (!source) return <BotImportSourcePicker onPick={setSource} onClose={onClose} />

  return (
    <BotImportDialog
      teamId={teamId}
      source={source}
      onBack={() => setSource(null)}
      onClose={onClose}
      onOpen={onOpen}
    />
  )
}
