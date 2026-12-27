import { relativeTimeFromNow } from '../../components/agent/panel/textUtils.ts'
import { locale, t } from '../../i18n/index.ts'

import type { ConnectedTool } from '../../types/team.ts'

/** What a row shows of a tool; `connected` is null when the date is not known. */
export type ConnectedToolRow = {
  id: string
  name: string
  place: string | null
  connected: string | null
  lastUsed: string
}

function dateText(iso: string, withTime: boolean): string {
  const at = new Date(iso)

  return at.toLocaleString(locale, {
    month: 'short',
    day: 'numeric',
    ...(at.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
    ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {}),
  })
}

const place = (tool: ConnectedTool) => (tool.local ? t('Runs on a computer') : tool.host)

const shared = (values: string[], value: string) => values.filter((v) => v === value).length > 1

/**
 * The rows, most recently used first. A tool names itself and may be listed more
 * than once, so rows that would read the same say more: the time next to the
 * same connected day, then the exact time each was last used.
 */
export function connectedToolRows(tools: ConnectedTool[]): ConnectedToolRow[] {
  const named = tools
    .toSorted((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt))
    .map((tool) => ({ tool, name: tool.name?.trim() || t('Unnamed tool') }))
  const dayOf = ({ tool, name }: (typeof named)[number]) =>
    JSON.stringify([name, tool.connectedAt && dateText(tool.connectedAt, false)])
  const days = named.map(dayOf)
  const rows = named.map((entry) => ({
    id: entry.tool.id,
    name: entry.name,
    place: place(entry.tool),
    connected:
      entry.tool.connectedAt && dateText(entry.tool.connectedAt, shared(days, dayOf(entry))),
    lastUsed: relativeTimeFromNow(entry.tool.lastUsedAt),
  }))
  const textOf = (row: ConnectedToolRow) => JSON.stringify({ ...row, id: undefined })
  const texts = rows.map(textOf)

  return rows.map((row, i) =>
    shared(texts, texts[i]!)
      ? { ...row, lastUsed: dateText(named[i]!.tool.lastUsedAt, true) }
      : row,
  )
}
