export type ApplyResourceIdentity = {
  apiVersion: string
  kind: string
  name: string
  namespace: string | null
}

export type AgentChatDeepLinkPayload = {
  prompt: string
  files: string[]
  cwd?: string
  source?: string
  teamId?: string
  /** Point and Ask only, never read from a link: send at once, into this task when set. */
  send?: boolean
  sessionId?: string
}

export type AppOpenDeepLinkPayload = {
  url: string
  path: string
  /** The conversation whose dock the page opens in, instead of the one on screen. */
  session?: string
}

// Emitted when the user clicks the "agent finished" native notification. The
// window is already shown/focused by the main process; the renderer's job is
// to put the conversation that fired it back on screen.
export type AgentFocusSessionPayload = {
  sessionId: string
  teamId?: string
  /** A dock tab to bring forward too, by its workspace tab id. */
  dockTab?: string
}

export type AgentChatSkillTarget = 'claude' | 'codex'
export type AgentChatSkillId = 'open-in-nuphos'

export type AgentChatSkillInstallResult = {
  skillId: AgentChatSkillId
  target: AgentChatSkillTarget
  path: string
  operation: 'created' | 'updated'
}

export type AgentChatSkillUninstallResult = {
  skillId: AgentChatSkillId
  target: AgentChatSkillTarget
  path: string
  operation: 'removed'
}

export type AgentChatSkillStatus = {
  skillId: AgentChatSkillId
  skillName: string
  description: string
  target: AgentChatSkillTarget
  label: string
  path: string
  skillPath: string
  helperPath: string
  installed: boolean
  upToDate: boolean
  skillExists: boolean
  helperExists: boolean
  helperExecutable: boolean
}

export type LocalSessionSource = 'claude-code' | 'codex'

export type LocalAgentSessionInfo = {
  id: string
  source: LocalSessionSource
  path: string
  title: string
  subtitle: string
  updatedAt: string
  /** Ids of listed sessions Claude Desktop started from this one as side sessions. */
  children?: string[]
}

/** Outcome of importing a local Claude Code / Codex session as a Nuphos
 *  conversation on a team agent. */
export type LocalSessionImportResult = {
  sessionId: string
  title: string
  messageCount: number
  /** Turns the import caps left out of the front of the transcript. */
  dropped: number
  /** Side sessions imported under it, at any depth. */
  children: number
  /** Side sessions that could not be imported; what they started nests one level up. */
  failed: number
}

/** A skill directory this computer already has, in `~/.claude/skills` (claude)
 *  or `~/.agents/skills` (codex). */
export type LocalSkillInfo = {
  /** `<source>/<name>` — a name can exist under both agents. */
  id: string
  name: string
  source: 'claude' | 'codex'
  path: string
  /** Where `path` resolves to when the skill's own entry is a link, else null. */
  linkedTo: string | null
  description: string | null
  /** What an import would upload; `outside` files come through a link out of the skill. */
  files: { relPath: string; realPath: string; size: number; outside: boolean }[]
  fileCount: number
  totalBytes: number
  /** A walk cap stopped short, so an import would be refused as incomplete. */
  truncated: boolean
  updatedAt: string
}

/** One picked skill after Import from this computer; mirrors main's outcome. */
export type LocalSkillImportOutcome = {
  id: string
  name: string
  status: 'imported' | 'skipped' | 'failed'
  reason?: 'name_taken' | 'builtin' | 'changed' | 'missing' | 'error' | 'incomplete' | 'too_large'
  message?: string
  keys: string[]
  /** Files the store would have rejected for size. */
  tooLarge: string[]
}

/** One "Sync my setup" pass: this computer's skill folders and CLAUDE.md, as personal ones. */
export type LocalSetupResult = {
  at: string
  syncedSkills: number
  uploadedFiles: number
  removedSkills: number
  skipped: {
    name: string
    reason:
      | 'too_large'
      | 'too_many_files'
      | 'name_taken'
      | 'over_budget'
      | 'unreadable'
      | 'needs_review'
      | 'name_clash'
    /** For `name_clash`: the folder whose copy stays here, and the earlier one that syncs. */
    folder?: string
    syncedFrom?: string
  }[]
  instruction: 'synced' | 'removed' | 'none' | 'too_long'
  instructionParts: number
  failed: string[]
  /** The folder each synced skill came from. */
  sources?: Record<string, string>
}

export type LocalSetupStatus = {
  autoSync: boolean
  running: boolean
  /** The folders synced, ~/.claude/skills first: a name in two goes from the first. */
  folders: { path: string; skills: number }[]
  /** Where Codex keeps its skills, offered as a folder to add. */
  codexFolder: string
  /** Skills linking outside their own folder: sync reads one only once reviewed. */
  linkedSkills: { name: string; files: LocalSkillInfo['files']; reviewed: boolean }[]
  claudeMdChars: number | null
  last: LocalSetupResult | null
  budget: { files: number; bytes: number }
}

export type PastedAttachmentPayload = {
  paths: string[]
  files: { name: string; type: string; bytes: ArrayBuffer }[]
}

// Workload kinds whose pod template can be restarted / edited in place.
export type ScalableWorkloadKind = 'Deployment' | 'StatefulSet' | 'DaemonSet'

/** The macOS grants this Mac's own screen needs: Screen Recording to show it, Accessibility for input. */
export type MacPermission = 'screen' | 'accessibility'

export type WindowMacPermissionsApi = {
  /** Whether Nuphos holds each grant; null off macOS. */
  appMacPermissions(): Promise<Record<MacPermission, boolean> | null>
  /** Asks macOS for that grant, which adds Nuphos to its list, and opens the list in System Settings. */
  appAskMacPermission(permission: MacPermission | 'microphone'): Promise<void>
  /** Quits and reopens Nuphos, which macOS needs before a new Screen Recording grant applies. */
  appRelaunch(): Promise<void>
  /** Point and Ask's switch, shortcut and the grants it needs (macOS 14 or later). */
  pointState(): Promise<PointState>
  pointSetEnabled(enabled: boolean): Promise<PointState>
  /** One of the offered shortcuts (Electron accelerators). */
  pointSetShortcut(shortcut: string): Promise<PointState>
  /** Asks for the microphone the first time, then opens its System Settings list. */
  pointAskMicrophone(): Promise<PointState>
}

/** What the Point and Ask HUD is told: a new question, or a key pressed in another app. */
export type PointHudEvent = 'ask' | 'shortcut' | 'escape'

/** A question on the HUD: where the pointer was, what it was over, and its picture. */
export type PointAsk = {
  id: number
  /** The display the HUD covers, in screen points; everything below is relative to it. */
  display: { x: number; y: number; width: number; height: number }
  point: { x: number; y: number }
  window: {
    app: string
    title: string
    bounds: { x: number; y: number; width: number; height: number }
  } | null
  picture: { thumbnail: string; width: number; height: number } | null
  error: 'no-screen-access' | 'no-display' | 'failed' | null
  /** The shortcut that started it (an Electron accelerator). */
  shortcut: string
  /** The team and task Nuphos showed when the shortcut was pressed. */
  teamId: string | null
  sessionId: string | null
}

/** The Point and Ask HUD's own window, loaded with `?point`. */
export type WindowPointHudApi = {
  pointHudAsk(): Promise<PointAsk | null>
  onPointHud(listener: (event: PointHudEvent) => void): () => void
  /** Into the task open when it was asked (`current`), or a new one. False when there is no
   * picture or no question to send. */
  pointHudSend(question: string, teamId: string, current: boolean): Promise<boolean>
  pointHudClose(): Promise<void>
  pointHudRetry(): Promise<void>
  pointHudCapturesMouse(captures: boolean): Promise<void>
  /** Brings Nuphos forward, at `path` when given. */
  pointHudOpenNuphos(path: string | null): Promise<void>
  pointHudOpenMicrophoneSettings(): Promise<void>
}

/** What the Point and Ask HUD is told: a new question, or a key pressed in another app. */
export type PointHudEvent = 'ask' | 'shortcut' | 'escape'

/** A question on the HUD: where the pointer was, what it was over, and its picture. */
export type PointAsk = {
  id: number
  /** The display the HUD covers, in screen points; everything below is relative to it. */
  display: { x: number; y: number; width: number; height: number }
  point: { x: number; y: number }
  window: {
    app: string
    title: string
    bounds: { x: number; y: number; width: number; height: number }
  } | null
  picture: { thumbnail: string; width: number; height: number } | null
  error: 'no-screen-access' | 'no-display' | 'failed' | null
  /** The team and task Nuphos showed when the shortcut was pressed. */
  teamId: string | null
  sessionId: string | null
}

/** The Point and Ask HUD's own window, loaded with `?point`. */
export type WindowPointHudApi = {
  pointHudAsk(): Promise<PointAsk | null>
  onPointHud(listener: (event: PointHudEvent) => void): () => void
  /** Into the task open when it was asked (`current`), or a new one. False when there is no
   * picture or no question to send. */
  pointHudSend(question: string, teamId: string, current: boolean): Promise<boolean>
  pointHudClose(): Promise<void>
  pointHudRetry(): Promise<void>
  pointHudCapturesMouse(captures: boolean): Promise<void>
  /** Brings Nuphos forward, at `path` when given. */
  pointHudOpenNuphos(path: string | null): Promise<void>
  pointHudOpenMicrophoneSettings(): Promise<void>
}

export type PointState = {
  supported: boolean
  enabled: boolean
  /** The chosen shortcut (an Electron accelerator). */
  shortcut: string
  /** The shortcuts on offer, the default first. */
  shortcuts: string[]
  /** False when off, or when another app holds the shortcut. */
  registered: boolean
  screenRecording: boolean
  microphone: 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown'
}
