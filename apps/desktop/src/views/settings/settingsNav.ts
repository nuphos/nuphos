import {
  Archive,
  Brain,
  CircleUserRound,
  CreditCard,
  Download,
  FileText,
  KeyRound,
  LockKeyhole,
  Monitor,
  MonitorSmartphone,
  MousePointerClick,
  RefreshCw,
  ScrollText,
  Settings,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  SunMedium,
  Users,
  Vault,
  Webhook,
} from 'lucide-react'

import { t } from '../../i18n/index.ts'

import type { LucideIcon } from 'lucide-react'

export type SettingsScope = 'user' | 'team'

export type SettingsNavItem = {
  key: string
  label: string
  icon: LucideIcon
  /** Other words the search box finds this section by. */
  keywords?: string[]
}

export type SettingsNavGroup = {
  title: string
  items: SettingsNavItem[]
}

export const USER_SETTINGS_DEFAULT_SECTION = 'account.profile'
export const TEAM_SETTINGS_DEFAULT_SECTION = 'workspace.general'
/** Opens Instructions on its Personal tab; not a Settings section of its own. */
export const PERSONAL_INSTRUCTIONS_SECTION = 'preferences.instructions'
/** The section a link lands on, and the Instructions tab it opens first. */
export function settingsLanding(section: string | undefined): {
  section: string
  instructionsScope: 'team' | 'personal'
} {
  if (section === PERSONAL_INSTRUCTIONS_SECTION)
    return { section: 'workspace.instructions', instructionsScope: 'personal' }

  return { section: section ?? TEAM_SETTINGS_DEFAULT_SECTION, instructionsScope: 'team' }
}

export const MY_PREFERENCES_DEFAULT_SECTION = PERSONAL_INSTRUCTIONS_SECTION

/** Team pages that live in Settings, by the workspace page key their links resolve to. */
const SETTINGS_SECTION_FOR_PAGE: Partial<Record<string, string>> = {
  'team.agents': 'workspace.computers',
  'team.agent-skills': 'workspace.skills',
  'team.agent-memories': 'workspace.memories',
  'team.billing': 'workspace.billing',
}

export function settingsSectionForPage(key: string): string | undefined {
  return SETTINGS_SECTION_FOR_PAGE[key]
}

/**
 * Where a link to a page hosted in Settings lands: the section, its search, and
 * the team whose Settings it opens. Undefined when the page is not in Settings;
 * null when the link names a team the viewer is not in, so nothing opens.
 */
export function settingsLinkTarget(
  navigation: { active: string; scope: { teamId: string }; filter?: string },
  teamIds: readonly string[],
): { section: string; filter?: string; teamId: string } | null | undefined {
  const section = settingsSectionForPage(navigation.active)

  if (!section) return undefined
  const { teamId } = navigation.scope

  return teamIds.includes(teamId) ? { section, filter: navigation.filter, teamId } : null
}

const TEAM_GROUPS: SettingsNavGroup[] = [
  {
    title: t('Team'),
    items: [
      { key: 'workspace.general', label: t('General'), icon: Settings },
      {
        key: 'workspace.computers',
        label: t('Computers'),
        icon: Monitor,
        keywords: [t('Add account'), 'claude', 'codex'],
      },
      { key: 'workspace.members', label: t('Members'), icon: Users },
      {
        key: 'workspace.encryption',
        label: t('Encryption'),
        icon: KeyRound,
        keywords: [t('Team key'), t('Recovery code')],
      },
      { key: 'workspace.billing', label: t('Billing'), icon: CreditCard },
      { key: 'workspace.instructions', label: t('Instructions'), icon: FileText },
      { key: 'workspace.skills', label: t('Skills'), icon: Sparkles },
      { key: 'workspace.memories', label: t('Memories'), icon: Brain },
      { key: 'workspace.webhooks', label: t('Webhooks'), icon: Webhook },
      { key: 'workspace.archived', label: t('Archived'), icon: Archive },
      { key: 'workspace.audit', label: t('Audit log'), icon: ScrollText },
    ],
  },
  {
    title: t('My preferences'),
    items: [{ key: 'preferences.localSetup', label: t('Sync my setup'), icon: RefreshCw }],
  },
]

const USER_GROUPS: SettingsNavGroup[] = [
  {
    title: t('Account'),
    items: [
      { key: 'account.profile', label: t('Profile'), icon: CircleUserRound },
      { key: 'account.devices', label: t('Signed-in devices'), icon: MonitorSmartphone },
      { key: 'account.mfa', label: t('Two-factor authentication'), icon: LockKeyhole },
      { key: 'account.vault', label: t('Vault'), icon: Vault },
    ],
  },
  {
    title: t('This computer'),
    items: [
      { key: 'device.appearance', label: t('Appearance'), icon: SunMedium },
      { key: 'device.updates', label: t('Updates'), icon: Download },
      { key: 'device.localExec', label: t('Local exec'), icon: SquareTerminal },
      { key: 'device.pointAndAsk', label: t('Point and Ask'), icon: MousePointerClick },
      {
        key: 'device.privacy',
        label: t('Privacy'),
        icon: ShieldCheck,
        // Found by what its switch turns off, and by the English words in any language.
        keywords: [
          t('Send crash reports and usage data'),
          'usage data',
          'crash reports',
          'analytics',
          'telemetry',
        ],
      },
    ],
  },
]

export function settingsScopeOf(section: string): SettingsScope {
  return section.startsWith('account.') || section.startsWith('device.') ? 'user' : 'team'
}

/** Point and Ask is listed only where it runs (macOS 14 or later). */
export function settingsNavGroups(scope: SettingsScope, pointAndAsk = false): SettingsNavGroup[] {
  if (scope === 'team') return TEAM_GROUPS
  if (pointAndAsk) return USER_GROUPS

  return USER_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => item.key !== 'device.pointAndAsk'),
  }))
}

export function filterSettingsNavGroups(
  groups: SettingsNavGroup[],
  query: string,
): SettingsNavGroup[] {
  const needle = query.trim().toLowerCase()

  if (!needle) return groups

  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) =>
        [item.label, ...(item.keywords ?? [])].some((word) => word.toLowerCase().includes(needle)),
      ),
    }))
    .filter((group) => group.items.length > 0)
}
