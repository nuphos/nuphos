import { EncryptionSection } from './EncryptionSection'
import { GeneralSection } from './GeneralSection'
import { InstructionsSection } from './InstructionsSection'
import { LocalExecSection } from './LocalExecSection'
import { LocalSetupSection } from './LocalSetupSection'
import { AppearanceSection } from './personalSections'
import { PointAndAskSection } from './PointAndAskSection'
import { PrivacySection } from './PrivacySection'
import { ProfileSection } from './ProfileSection'
import { SignedInDevicesSection } from './SignedInDevicesSection'
import { TwoFactorSection } from './TwoFactorSection'
import { UpdatesSection } from './UpdatesSection'
import { VaultSection } from './VaultSection'
import { WebhooksSection } from './WebhooksSection'

import type { AtlasTeam, UserInfo } from '../../types'
import type { InstructionScope } from '../../types/instructions'
import type { ReactNode } from 'react'

type SectionProps = {
  team: AtlasTeam | undefined
  user: UserInfo
  onUserUpdated: (user: UserInfo) => void
  onTeamUpdated: (team: AtlasTeam) => void
  onTeamRemoved: (teamId: string) => void
  onSignOut: () => void
  onOpenConversation?: (sessionId: string) => void
  /** Which Instructions tab opens first. */
  instructionsScope?: InstructionScope
}

const SECTIONS: Partial<Record<string, (props: SectionProps) => ReactNode>> = {
  'workspace.general': ({ team, user, onTeamUpdated, onTeamRemoved }) => (
    <GeneralSection
      team={team}
      userEmail={user.email}
      onTeamUpdated={onTeamUpdated}
      onTeamRemoved={onTeamRemoved}
    />
  ),
  'workspace.encryption': ({ team, user }) => <EncryptionSection team={team} userId={user.id} />,
  'workspace.instructions': ({ team, instructionsScope }) => (
    <InstructionsSection team={team} initialScope={instructionsScope} />
  ),
  'workspace.webhooks': ({ team }) => <WebhooksSection team={team} />,
  'preferences.localSetup': ({ team }) => <LocalSetupSection team={team} />,
  'account.profile': ({ user, onSignOut, onUserUpdated }) => (
    <ProfileSection user={user} onSignOut={onSignOut} onUserUpdated={onUserUpdated} />
  ),
  'account.devices': ({ onSignOut }) => <SignedInDevicesSection onSignOut={onSignOut} />,
  'account.mfa': ({ onSignOut }) => <TwoFactorSection onSignOut={onSignOut} />,
  'account.vault': ({ user }) => <VaultSection userId={user.id} />,
  'device.appearance': () => <AppearanceSection />,
  'device.updates': () => <UpdatesSection />,
  'device.pointAndAsk': () => <PointAndAskSection />,
  'device.privacy': () => <PrivacySection />,
  'device.localExec': ({ team, onOpenConversation }) => (
    <LocalExecSection currentTeamId={team?.id} onOpenConversation={onOpenConversation} />
  ),
}

export function SettingsSectionBody({ section, ...props }: SectionProps & { section: string }) {
  return SECTIONS[section]?.(props) ?? null
}
