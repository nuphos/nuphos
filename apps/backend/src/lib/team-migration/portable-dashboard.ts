import type { NuphosDashboard } from '@/models'

function serializeDashboard(doc: NuphosDashboard) {
  return {
    id: doc._id.toHexString(),
    teamId: doc.teamId.toHexString(),
    name: doc.name,
    layout: doc.layout.map((l) => ({
      panelId: l.panelId.toHexString(),
      x: l.x,
      y: l.y,
      w: l.w,
      h: l.h,
    })),
    timeRange: {
      periodStart: doc.timeRange.periodStart.toISOString(),
      periodEnd: doc.timeRange.periodEnd.toISOString(),
      granularity: doc.timeRange.granularity ?? null,
    },
    rangePreset: doc.rangePreset ?? null,
    cadence: doc.cadence ?? null,
    nextRefreshAt: doc.nextRefreshAt?.toISOString() ?? null,
    lastScheduledRefreshAt: doc.lastScheduledRefreshAt?.toISOString() ?? null,
    visibility: doc.visibility ?? 'team',
    createdBy: doc.createdBy,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
    // Set once the dashboard has a Board; it is read-only from then on.
    convertedAt: doc.convertedAt?.toISOString() ?? null,
  }
}

/** A dashboard as a team archive carries it. */
export function portableDashboard(row: NuphosDashboard) {
  const {
    nextRefreshAt: _next,
    lastScheduledRefreshAt: _last,
    visibility: _visibility,
    // Boards are not archived, so an imported copy is an ordinary, editable dashboard.
    convertedAt: _converted,
    ...portable
  } = serializeDashboard(row)

  return portable
}
