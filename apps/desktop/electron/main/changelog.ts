import { BrowserWindow } from 'electron'

import { siteUrl } from '../../src/lib/siteUrl.ts'
import { isNuphosCloud } from '../api-endpoint.ts'

import { CHANGELOG_FEED_URL, parseChangelogFeed } from './changelog-feed.ts'
import { onMainLocaleChange } from './i18n-electron.ts'
import { mainLanguage } from './i18n.ts'

import type { ChangelogEntry } from './changelog-feed.ts'

export type ChangelogState = { kind: 'unavailable' } | { kind: 'ready'; entries: ChangelogEntry[] }

const POLL_INTERVAL_MS = 6 * 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 10_000

let changelogState: ChangelogState = { kind: 'unavailable' }
let changelogTimer: ReturnType<typeof setInterval> | null = null
let fetchInFlight = false

function setChangelogState(next: ChangelogState) {
  changelogState = next
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('changelog:status', next)
  }
}

export function getChangelogState(): ChangelogState {
  return changelogState
}

/** The entries at a feed address; null when it can't be read or lists none. */
async function readFeed(url: string): Promise<ChangelogEntry[] | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })

    if (!res.ok) throw new Error(`changelog feed http ${String(res.status)}`)
    const entries = parseChangelogFeed(await res.json())

    return entries && entries.length > 0 ? entries : null
  } catch {
    return null
  }
}

export async function fetchChangelogOnce() {
  if (!isNuphosCloud()) {
    setChangelogState({ kind: 'unavailable' })

    return
  }
  if (fetchInFlight) return
  fetchInFlight = true
  const language = mainLanguage()
  const url = siteUrl(CHANGELOG_FEED_URL, language)
  let entries = await readFeed(url)

  if (!entries && url !== CHANGELOG_FEED_URL) entries = await readFeed(CHANGELOG_FEED_URL)
  fetchInFlight = false
  // The language changed meanwhile, so this text is already the wrong one.
  if (mainLanguage() !== language) return fetchChangelogOnce()
  // Without a readable feed the What's New UI simply stays hidden. Never
  // surface this to the user.
  if (isNuphosCloud() && entries) setChangelogState({ kind: 'ready', entries })
  else setChangelogState({ kind: 'unavailable' })
}

export function startChangelogPolling() {
  if (changelogTimer) return
  onMainLocaleChange(() => void fetchChangelogOnce())
  void fetchChangelogOnce()
  changelogTimer = setInterval(() => void fetchChangelogOnce(), POLL_INTERVAL_MS)
}
