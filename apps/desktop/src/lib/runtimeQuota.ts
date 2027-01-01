import { t } from '../i18n/index.ts'

import type { RuntimeQuota, RuntimeQuotaWindow } from '../types/runtime'

export type QuotaTone = 'ok' | 'warning' | 'danger' | 'exhausted'

export function mostConstrainedWindow(quota: RuntimeQuota | undefined): RuntimeQuotaWindow | null {
  if (!quota?.available || quota.windows.length === 0) return null

  let worst = quota.windows[0]

  for (const window of quota.windows) if (window.usedPercent > worst.usedPercent) worst = window

  return worst
}

const labelParts = (window: RuntimeQuotaWindow) => window.label.split(' · ')
const isHourPart = (part: string) => /^\d+-hour$/u.test(part)
const windowHours = (window: RuntimeQuotaWindow) =>
  labelParts(window).find(isHourPart)?.split('-')[0]
const isWeekly = (window: RuntimeQuotaWindow) => labelParts(window).includes('Weekly')

/** What a window is metered for, when it is not the whole account: "Gemini" in "Gemini · 5-hour",
 *  "Opus" in "Weekly · Opus". */
const windowScope = (window: RuntimeQuotaWindow) =>
  window.label === 'Rolling window'
    ? undefined
    : labelParts(window).find((part) => part !== 'Weekly' && !isHourPart(part))

export type QuotaRow = { name: string; window: RuntimeQuotaWindow }

/** The usage `model` draws on. Antigravity keeps one quota per model family, the `3p-` windows
 *  for Claude and GPT and the rest for Gemini; every other runtime, and a model of neither
 *  family, keeps them all. The backend's `windowsFor` decides the same way. */
export function modelQuota(quota: RuntimeQuota | undefined, model = ''): RuntimeQuota | undefined {
  const gemini = /gemini/iu.test(model)
  const thirdParty = /claude|gpt/iu.test(model)

  if (quota?.provider !== 'antigravity' || gemini === thirdParty) return quota

  return {
    ...quota,
    windows: quota.windows.filter((window) => window.id.startsWith('3p-') === thirdParty),
  }
}

/** The unscoped windows, or, when there are none, the scoped ones. */
const unscopedFirst = (windows: RuntimeQuotaWindow[]) => {
  const unscoped = windows.filter((window) => !windowScope(window))

  return unscoped.length > 0 ? unscoped : windows
}

const tightest = (windows: RuntimeQuotaWindow[]) =>
  windows.reduce<RuntimeQuotaWindow | undefined>(
    (worst, window) => (!worst || window.usedPercent > worst.usedPercent ? window : worst),
    undefined,
  )

/** The lines a runtime's usage is read from: the session window (the shortest hour-window, or
 *  OpenCode Go's rolling one) and the weekly one. A window metered per model (Antigravity's
 *  "Gemini · 5-hour") only fills a line the account has no general window for, as the tightest
 *  of its kind, and its row carries the model. Every other window stays in the tooltip.
 *  A runtime with neither (a monthly credit period, say) reads its one most constrained window
 *  under its own name. */
export function quotaRows(quota: RuntimeQuota | undefined): QuotaRow[] {
  if (!quota?.available) return []
  const rolling = quota.windows.find((window) => window.label === 'Rolling window')
  const hourly = unscopedFirst(quota.windows.filter((window) => windowHours(window)))
  const shortest = Math.min(...hourly.map((window) => Number(windowHours(window))))
  const session = tightest(hourly.filter((window) => Number(windowHours(window)) === shortest))
  const week = tightest(unscopedFirst(quota.windows.filter(isWeekly)))
  const rows: QuotaRow[] = []
  const add = (short: string, window: RuntimeQuotaWindow) => {
    const scope = windowScope(window)

    rows.push({ name: scope ? `${short} ${scope}` : short, window })
  }

  if (session) add(t('{h}h', { h: windowHours(session) ?? '' }), session)
  if (!session && rolling) add(t('Roll'), rolling)
  if (week) add(t('Week'), week)
  if (rows.length > 0) return rows
  const only = mostConstrainedWindow(quota)
  const names: Record<string, string> = { Monthly: t('Month'), Daily: t('Day') }

  if (!only) return []

  return [{ name: names[only.label] ?? only.label, window: only }]
}

/** The line of `quotaRows` that reads when only one fits: the tightest. A window that stays in
 *  the tooltip (Claude's "Weekly · Opus", say) never picks it. */
export function tightestQuotaRow(quota: RuntimeQuota | undefined): QuotaRow | undefined {
  return quotaRows(quota).reduce<QuotaRow | undefined>(
    (worst, row) => (!worst || row.window.usedPercent > worst.window.usedPercent ? row : worst),
    undefined,
  )
}

/** The line of a runtime no model is picked for yet: the model family with the most left, since
 *  the runtime can still run on it while another is used up. */
export function pickerQuotaRow(quota: RuntimeQuota | undefined): QuotaRow | undefined {
  return ['gemini', 'claude']
    .flatMap((family) => tightestQuotaRow(modelQuota(quota, family)) ?? [])
    .sort((a, b) => a.window.usedPercent - b.window.usedPercent)
    .at(0)
}

/** Warning from 80% used and danger from 95%, as on iOS and Android. `exhausted` is danger too,
 *  but only a spent window reads "Limit". */
export function usageTone(usedPercent: number): QuotaTone {
  if (usedPercent >= 100) return 'exhausted'
  if (usedPercent >= 95) return 'danger'

  return usedPercent >= 80 ? 'warning' : 'ok'
}

export function quotaWindowTone(window: RuntimeQuotaWindow): QuotaTone {
  return usageTone(window.usedPercent)
}

export function quotaTone(quota: RuntimeQuota | undefined): QuotaTone {
  const worst = mostConstrainedWindow(quota)

  return worst ? quotaWindowTone(worst) : 'ok'
}

/** With no figure to show, the agent's own reason is the whole answer. */
export function quotaNote(quota: RuntimeQuota | undefined): string | null {
  if (!quota || quota.available) return null

  return quota.reason ?? null
}

/** The usage probe found no sign-in on the agent (the Agents page shows it as the
 *  Usage stat). Turns there fail until it is signed in again. A self-hosted agent
 *  signed in through `CLAUDE_CODE_OAUTH_TOKEN` reads the same, so this warns and
 *  never blocks. The reason is reported by the computer. */
export function quotaSignedOut(quota: RuntimeQuota | undefined): boolean {
  return quota?.available === false && quota.reason === 'Sign in required'
}

/** What is still unspent, floored so a nearly empty window never reads as more than it has. */
export function quotaLeftPercent(window: RuntimeQuotaWindow): number {
  return Math.max(0, Math.min(100, Math.floor(100 - window.usedPercent)))
}

export function quotaSummary(quota: RuntimeQuota | undefined): string | null {
  const worst = mostConstrainedWindow(quota)

  if (!worst) return null

  return t('{percent}% left', { percent: quotaLeftPercent(worst) })
}

/** "2d 5h", "3h 20m" or "12m" until the reset; nothing when it is unknown or
 *  already past. The composer chip shows it bare, everything else through
 *  formatResetsIn. */
export function formatResetsDuration(
  resetsAt: string | null | undefined,
  now: Date = new Date(),
): string | null {
  const ms = Date.parse(resetsAt ?? '') - now.getTime()

  // NaN, for an unknown or unreadable time, fails this as well as a past one.
  if (Number.isNaN(ms) || ms <= 0) return null
  const total = Math.ceil(ms / 60_000)
  const days = Math.floor(total / 1440)
  const hours = Math.floor((total % 1440) / 60)
  const minutes = total % 60
  let time = t('{minutes}m', { minutes })

  if (days > 0) time = t('{days}d {hours}h', { days, hours })
  else if (hours > 0) time = t('{hours}h {minutes}m', { hours, minutes })

  return time
}

/** "resets in 2d 5h", "resets in 3h 20m" or "resets in 12m"; nothing when the
 *  reset is unknown or already past. Every usage bar and usage-limit notice uses it. */
export function formatResetsIn(
  resetsAt: string | null | undefined,
  now: Date = new Date(),
): string | null {
  const time = formatResetsDuration(resetsAt, now)

  return time && t('resets in {time}', { time })
}

export function quotaWindowLine(window: RuntimeQuotaWindow, now: Date): string {
  const reset = formatResetsIn(window.resetsAt, now)
  const left = t('{name}: {percent}% left', {
    name: window.label,
    percent: quotaLeftPercent(window),
  })

  return reset ? `${left} · ${reset}` : left
}

export function quotaDetailLines(
  quota: RuntimeQuota | undefined,
  now: Date = new Date(),
): string[] {
  if (!quota?.available) return []

  return quota.windows.map((window) => quotaWindowLine(window, now))
}

/**
 * Usage of a runtime on a Vault token. Anthropic reports usage for a Claude login only: a
 * `claude setup-token` token lacks the `user:profile` scope its usage endpoint asks for.
 */
export const vaultUsage = (quota: RuntimeQuota | undefined, onVault: boolean) =>
  onVault && quota && !quota.available
    ? { ...quota, reason: t('Not reported for Vault tokens') }
    : quota
