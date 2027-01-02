import clsx from 'clsx'
import { Sun as SunIcon, Moon as MoonIcon, Monitor as MonitorIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import { api } from '../../api'
import {
  chineseScriptPreference,
  setChineseScriptPreference,
} from '../../components/agent/panel/voiceDictation'
import { AppSelect } from '../../components/ui/select'
import { toast } from '../../components/ui/toast'
import { UiIcon } from '../../components/ui/ui-icon'
import { useTheme } from '../../hooks/useTheme'
import { LOCALES, locale, setLocale, t } from '../../i18n'
import { isMac } from '../../lib/platform'
import { AuditLogView } from '../AuditLogView'
import { TeamMembersView } from '../TeamMembersView'

import { Field, SectionHeader } from './shared'

import type { ChineseScript } from '../../components/agent/panel/voiceDictation'
import type { ThemePreference } from '../../hooks/useTheme'
import type { JournalChatTarget } from '../../lib/journalEvent'
import type { LucideIcon } from 'lucide-react'

export function MembersSection({
  teamId,
  currentUserId,
}: {
  teamId: string | undefined
  currentUserId: string
}) {
  if (!teamId) {
    return (
      <div className="max-w-[640px] mx-auto py-10 px-8 text-[13px] text-tertiary">
        {t('No team selected.')}
      </div>
    )
  }

  return (
    <div className="flex-1 min-h-0">
      {/* No `filter` prop: the Settings overlay hides the main shell, so there
          is no toolbar search to drive it — the view renders its own instead. */}
      <TeamMembersView teamId={teamId} currentUserId={currentUserId} refreshKey={0} />
    </div>
  )
}

export function AuditSection({
  teamId,
  onOpenConversation,
}: {
  teamId: string | undefined
  onOpenConversation?: (sessionId: string, locate?: JournalChatTarget) => void
}) {
  if (!teamId) {
    return (
      <div className="max-w-[640px] mx-auto py-10 px-8 text-[13px] text-tertiary">
        {t('No team selected.')}
      </div>
    )
  }

  return (
    <div className="flex-1 min-h-0 min-w-0">
      {/* No `filter` prop: the Settings overlay has no toolbar to drive it, so
          the view renders its own search box instead. */}
      <AuditLogView teamId={teamId} refreshKey={0} onOpenConversation={onOpenConversation} />
    </div>
  )
}

const THEME_OPTIONS: { value: ThemePreference; label: string; icon: LucideIcon }[] = [
  { value: 'system', label: t('System'), icon: MonitorIcon },
  { value: 'light', label: t('Light'), icon: SunIcon },
  { value: 'dark', label: t('Dark'), icon: MoonIcon },
]

// Rendered by scripts/render-app-icons.mjs; B2 is the bundled icon, A the original mark.
const APP_ICON_CHARACTERS = [
  t('Napoleon'),
  t('Pearl Earring'),
  t('Van Gogh'),
  t('The Scream'),
  t('Son of Man'),
]
const APP_ICON_LAYOUTS = [t('Classic'), t('Bleed'), t('Peek')]
const APP_ICONS = [
  { id: 'A', name: 'Nuphos' },
  ...APP_ICON_CHARACTERS.flatMap((character, c) =>
    APP_ICON_LAYOUTS.map((layout, l) => ({
      id: `${'BCDEF'[c]}${String(l + 1)}`,
      name: t('{character}, {layout}', { character, layout }),
    })),
  ),
]

function AppIconPicker() {
  const [selected, setSelected] = useState<string>()

  useEffect(() => {
    void api.appGetAppIcon().then(setSelected)
  }, [])

  const choose = (id: string) => {
    setSelected(id)
    api
      .appSetAppIcon(id)
      .catch((e: unknown) => toast.apiError(t('Could not change the app icon'), e))
  }

  return (
    <fieldset className="mt-8">
      <legend className="mb-1.5 text-[12.5px] font-medium text-secondary">{t('App icon')}</legend>
      <div className="grid grid-cols-8 gap-2" role="group" aria-label={t('App icon')}>
        {APP_ICONS.map(({ id, name }) => (
          <button
            key={id}
            type="button"
            title={name}
            aria-label={name}
            aria-pressed={selected === id}
            onClick={() => choose(id)}
            className={clsx(
              'aspect-square rounded-xl border-2 transition-colors',
              selected === id
                ? 'border-action-primary/70 bg-state-selected'
                : 'border-transparent hover:border-line-control',
            )}
          >
            <img src={`/app-icons/${id}.png`} alt="" className="w-full h-full" draggable={false} />
          </button>
        ))}
      </div>
      <p className="mt-1.5 text-[12px] text-tertiary">
        {t('Shown in the Dock while Nuphos runs.')}
      </p>
    </fieldset>
  )
}

const CHINESE_SCRIPT_OPTIONS: { value: ChineseScript; label: string }[] = [
  { value: 'auto', label: t('Auto') },
  { value: 'simplified', label: t('Simplified') },
  { value: 'traditional', label: t('Traditional') },
]

function ChineseScriptField() {
  const [script, setScript] = useState(chineseScriptPreference)
  const label = t('Chinese characters in voice input')

  return (
    <div className="mt-5">
      <Field label={label}>
        <AppSelect
          value={script}
          onValueChange={(next) => {
            setChineseScriptPreference(next as ChineseScript)
            setScript(next as ChineseScript)
          }}
          options={CHINESE_SCRIPT_OPTIONS}
          ariaLabel={label}
        />
      </Field>
    </div>
  )
}

export function AppearanceSection() {
  const { preference, setPreference } = useTheme()

  return (
    <div>
      <SectionHeader
        title={t('Appearance')}
        description={t('Choose how the app looks on this device.')}
      />
      <Field label={t('Theme')}>
        <div className="grid grid-cols-3 gap-2">
          {THEME_OPTIONS.map((option) => {
            const active = preference === option.value

            return (
              <button
                key={option.value}
                type="button"
                onClick={() => setPreference(option.value)}
                className={clsx(
                  'flex flex-col items-center justify-center gap-2 h-[88px] rounded-lg border text-[13px] font-medium transition-colors',
                  active
                    ? 'border-action-primary/70 bg-state-selected text-main'
                    : 'border-line-control bg-surface text-secondary hover:border-line-control hover:text-main',
                )}
              >
                <UiIcon
                  size={16}
                  icon={option.icon}
                  className={clsx('w-4 h-4', active ? 'text-primary' : 'text-tertiary')}
                />
                {option.label}
              </button>
            )
          })}
        </div>
      </Field>
      <div className="mt-5">
        <Field label={t('Language')}>
          <AppSelect
            value={locale}
            onValueChange={(next) => setLocale(next as typeof locale)}
            options={LOCALES.map((l) => ({ value: l.code, label: l.name }))}
            ariaLabel={t('Language')}
          />
        </Field>
      </div>
      <ChineseScriptField />
      {isMac && <AppIconPicker />}
    </div>
  )
}
