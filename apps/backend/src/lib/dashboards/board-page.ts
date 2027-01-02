import { orderedPanels } from '@/lib/dashboards/board-conversion'
import { replaceRetiredPage } from '@/lib/dashboards/board-conversion-page'
import { dashboardPanels, nuphosDashboards } from '@/models'

import type { Board } from '@/models/boards'

/**
 * The page to send for a Board. One converted from a Dashboard and not edited since is
 * sent as the current page; the stored one is never written, so it stays recoverable.
 */
export async function boardPage({ _id, html }: Board): Promise<string> {
  const replaced = await replaceRetiredPage(html, async () => {
    // A converted Dashboard keeps its id and is read-only, so these are the titles the
    // page was made with. Any difference means somebody changed the page.
    const dashboard = await nuphosDashboards().findOne({ _id, convertedAt: { $exists: true } })

    if (!dashboard) return []
    const panels = await dashboardPanels()
      .find({ teamId: dashboard.teamId, dashboardId: _id })
      .toArray()

    return orderedPanels(dashboard, panels).map((panel) => panel.title)
  })

  return replaced ?? html
}
