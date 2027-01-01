/** A device in the signed-in user's vault, as the main process reports it. */
export type VaultDevice = {
  id: string
  name: string
  state: 'pending' | 'enrolled'
  /** Compared on both screens before a device is approved. */
  fingerprint: string
}

export type VaultStatus = {
  /** This app's device, when the vault knows it. */
  thisDeviceId: string | null
  devices: VaultDevice[]
}

/** Whether losing every device still leaves a way back to the team key. */
export type TeamKeyBackup = {
  recoveryVerifiedAt: string | null
  personalDevices: number
  satisfied: boolean
}

/** A device, computer or recovery code given the team key, or waiting for it. */
export type TeamKeyRecipient = {
  id: string
  userId: string
  name: string
  kind: 'device' | 'computer' | 'recovery'
  state: 'pending' | 'approved'
  fingerprint: string
  /** Whether the next version goes to it too, as far as this app can tell. */
  keeps: boolean
}

export type TeamKeyStatus = {
  /** This app's device among the recipients, when it asked. */
  thisRecipientId: string | null
  /** What this app shows while it waits: the approving administrator types it in. */
  code: string | null
  /** Whether this app opened and checked every version, not what the backend says. */
  holds: boolean
  /** The latest version, or null before the team key is made. */
  version: number | null
  /** An older app made the newest version. Devices take the key again once there is a new one. */
  unlinked: boolean
  rotationRequired: boolean
  backup: TeamKeyBackup
  recipients: TeamKeyRecipient[]
}

export type VaultItemSummary = {
  name: string
  updatedAt: string
  /** The devices it is shared with: the only ones holding its key. */
  deviceIds: string[]
}
