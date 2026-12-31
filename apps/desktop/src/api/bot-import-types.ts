/** The other apps a Bot can be brought over from. */
export type BotImportSource = 'grok-bot' | 'orca'

export type BotImportTarget = { teamId: string; runtimeId: string; agentRuntime: string }
/** Where an import starts: a preview that names no runtime takes the one a new Bot would, and returns it in `target`. */
export type BotImportStart = { teamId: string } | BotImportTarget
export type StarterBotOptions = {
  name: string
  locale: string
  connectorNames: string[]
}

export type BotImportSetup = {
  key: string
  name: string
  instructions: string
  memories: string[]
  schedules: {
    key: string
    name: string
    prompt: string
    requestedEnabled: boolean
    timeZone: string
    schedule:
      | { kind: 'cron'; expression: string }
      | { kind: 'interval'; seconds: number }
      // An email or calendar event of the owner's connected account, e.g. `gmail.new_message`.
      | {
          kind: 'event'
          event: string
          config?: Record<string, string | number>
          payloadFilters?: { path: string; in?: string[]; notIn?: string[] }[]
        }
  }[]
  manualTasks: { name: string; prompt: string; reason: string }[]
}
export type BotImportPreview = {
  id: string
  running?: boolean
  digest: string
  target: Omit<BotImportTarget, 'teamId'>
  expiresAt: string
  avatars?: Record<string, string>
  selection?: Omit<BotImportSelection, 'scheduleActivationConfirmed'>
  manifest: {
    source: { application: BotImportSource | 'nuphos-template' | 'nuphos-bot' }
    requirements?: { provider: string; required: boolean; reason: string }[]
    bots: (BotImportSetup & {
      avatar?: string
      skills: { key: string; directory: string }[]
      files: { path: string; destination: string }[]
    })[]
    chats: (BotImportSetup & { members: string[]; lead?: string })[]
  }
  items: {
    key: string
    kind: 'bot' | 'chat'
    sessionId: string
    privateChatId?: string
    state: 'pending' | 'applied' | 'failed'
    warnings: string[]
    error?: string
  }[]
}
export type BotImportSelection = {
  botKeys: string[]
  chatKeys: string[]
  enableSchedules: boolean
  scheduleActivationConfirmed: boolean
}

/** A template from the nuphos/bot-templates catalog, as the app shows it before a Bot is added. */
export type BotTemplate = {
  id: string
  version: string
  name: string
  author: string
  official: boolean
  featured: boolean
  category: string
  /** A built-in avatar file name; the app checks it before showing it. */
  avatar: string
  summary: string
  highlights: string[]
  examples: string[]
  integrations: { name: string; required: boolean; reason: string }[]
}
