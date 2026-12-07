// Usage the made-up computer reports for each agent in the runtime usage scenario.
const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString()
const ready = { cli: { installed: true, loggedIn: true }, usageAt: new Date().toISOString() }

const codexWindow = (used: number, seconds: number, resetHours: number) => ({
  used_percent: used,
  limit_window_seconds: seconds,
  reset_after_seconds: resetHours * 3600,
})

export const agents = {
  codex: {
    ...ready,
    usage: {
      plan_type: 'plus',
      rate_limit: {
        primary_window: codexWindow(38, 18_000, 1.2),
        secondary_window: codexWindow(100, 604_800, 53),
      },
    },
  },
  dsh: {
    ...ready,
    usage: {
      usage: {
        rolling: { percent: 10, resetsAt: inHours(3.1) },
        weekly: { percent: 25, resetsAt: inHours(101) },
      },
    },
  },
  // Quota per model group: Gemini has room, Claude & GPT is used up (a reset time, no fraction).
  antigravity: {
    ...ready,
    usage: {
      status: 'SUCCESS',
      command: {
        data: {
          groups: [
            {
              buckets: [
                { id: 'gemini-5h', remaining_fraction: 0.87, reset_time: inHours(3.5) },
                { id: 'gemini-weekly', remaining_fraction: 0.85, reset_time: inHours(101) },
              ],
            },
            { buckets: [{ id: '3p-5h', reset_time: inHours(2.2) }] },
          ],
        },
      },
    },
  },
  grok: {
    ...ready,
    usage: {
      config: { creditUsagePercent: 45, currentPeriod: { type: 'USAGE_PERIOD_TYPE_MONTHLY' } },
    },
  },
}
export const claude = {
  five_hour: { utilization: 0, resets_at: inHours(4.8) },
  seven_day: { utilization: 82, resets_at: inHours(53) },
  seven_day_opus: { utilization: 88, resets_at: inHours(101) },
}
