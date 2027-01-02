import type { RuntimeUpdateStatus } from './runtime-update.ts'
import type { AgentProvider } from './runtime.ts'

export type UserInfo = {
  id: string
  name: string
  email: string
  username: string
  avatarURL?: string
  language?: string
  createdAt?: string
}

export type SocialProvider = 'google' | 'apple' | 'oidc'

/** An account signed in on this computer (electron/auth/accounts.ts); never its token. */
export type AccountSummary = {
  /** `<user id>@<backend>`: the same user on two backends is two accounts. */
  key: string
  /** The backend that issued its token. */
  api: string
  userInfo?: UserInfo
  active: boolean
}

export type AuthStatus = { loggedIn: false } | { loggedIn: true; user: UserInfo; token: string }

/** One of the account's sign-ins, as GET /auth/sessions lists it. */
export type SignInSession = {
  id: string
  current: boolean
  createdAt: string
  lastUsedAt: string
  expiresAt: string
  ip: string | null
  city: string | null
  country: string | null
  /** The app's own name and version, e.g. `nuphos-desktop/1.2.0`. */
  client: string | null
  userAgent: string | null
}

/** Two-factor authentication on the account (`GET /auth/mfa`). */
export type MfaStatus = {
  enabled: boolean
  enabledAt: string | null
  recoveryCodesRemaining: number
  /** Absent from a backend without passkeys. */
  passkeys?: { id: string; name: string; createdAt: string }[]
}

/** A new authenticator secret, to scan or type in before confirming. */
export type MfaSetup = { secret: string; otpauthUrl: string }

export * from './personal-credentials.ts'

export type UpdaterState =
  | { kind: 'idle' }
  /** A self-hosted backend: the app checks for updates only when asked. */
  | { kind: 'manual' }
  | { kind: 'checking' }
  | { kind: 'up-to-date' }
  /** This copy cannot update itself: an unpacked build, or not an AppImage on Linux. */
  | { kind: 'unavailable' }
  | {
      kind: 'downloading'
      version: string
      transferred: number
      total: number
      bytesPerSecond: number
    }
  /** installerUrl: set when the last restart came back without this version. */
  | { kind: 'ready'; version: string; installerUrl: string | null }
  /** A Mac copy on a read-only volume (a disk image, or Downloads), which never updates.
   * movable: the app can move itself into Applications. */
  | { kind: 'read-only'; movable: boolean }
  | { kind: 'error' }

export type ChangelogEntry = {
  slug: string
  title: string
  summary: string
  date: string
  coverUrl: string
  url: string
}

export type ChangelogState = { kind: 'unavailable' } | { kind: 'ready'; entries: ChangelogEntry[] }

/** Compatibility with older servers; never used to restrict access. */
export type TeamBillingSummary = { activated: boolean; active: boolean }

/** The team's own Google OAuth client, and whether members can connect through Composio without one. */
export type TeamGoogleClient = {
  clientId: string | null
  composio: boolean
  redirectUris?: string[]
}

export type AtlasTeam = {
  id: string
  name: string
  avatarUrl?: string
  ownerID?: string
  contactEmails?: string[]
  allowedEmailDomains?: string[]
  agentRuntime?: AgentProvider
  createdAt?: string
  isOwner?: boolean
  role?: TeamRole
  /** Whether the signed-in member's email is on a public provider, so its domain can't be allowed. */
  viewerEmailDomainPublic?: boolean
  /** What the server may do with the team's data: `memory` is agent memory, `cloudSearch` false means end-to-end encrypted. */
  capabilities?: { memory: boolean; cloudSearch: boolean }
  billing?: TeamBillingSummary
  /** Free Boxes the cleanup deleted, newest last. */
  freeBoxesDeleted?: { deviceId: string; at: string }[]
}

export type OpenAbRuntimeStatus = {
  runtimeVersion?: string
  runtimeUpdate?: RuntimeUpdateStatus
  configured: boolean
  selected: boolean
  online?: boolean
  latencyMs?: number
  uptimeSeconds?: number
  agentProcesses?: number
  acpConnections?: number
  connected: boolean
  connectedAtMs?: number
  attachedConversations: number | null
  busyConversations: number | null
  /** Whether the runtime holds a provider credential of its own. Absent means it
   *  cannot say — never that it is signed out. */
  authenticated?: boolean
  /** When a sign-in that lapses on its own (a one-year token) does; absent for one that refreshes. */
  credentialExpiresAt?: string
  /** Signed in with an API key rather than an account. */
  apiKey?: true
  /** The agent's owner revoked this team's connection; the runtime has to be joined again as a computer. */
  credentialRevoked?: boolean
}

export type DiscoverableTeam = {
  id: string
  name: string
  avatarUrl?: string
  memberCount: number
  memberPreviews: { name: string; avatarURL: string }[]
}

export type TeamRole = 'ADMINISTRATOR' | 'EDITOR' | 'VIEWER'

export type TeamMember = UserInfo & {
  role: TeamRole
  joinedAt: string
  /** ISO time this member was removed from the team; present only for members
   *  fetched with `includeRemoved`. Absent for active members. */
  removedAt?: string
}

export type TeamInvitation = {
  id: string
  inviterId: string
  teamId: string
  team?: Pick<AtlasTeam, 'id' | 'name' | 'avatarUrl'>
  invitedAt: string
  inviteeEmail: string
  acceptedAt?: string
  rejectedAt?: string
  inviteUrl?: string
  role?: TeamRole
}

export type SidebarFavoriteCloudEntry = { label: string; key?: string; href?: string }
export type SidebarFavoritesCloudSnapshot = {
  entries: SidebarFavoriteCloudEntry[]
  revision: number
  updatedAt: string | null
}

/** A repository a home card follows, addressed the way the GitHub API routes need it. */
export type HomeRepo = { installationId: number; fullName: string }

export type HomePullStatus = 'open' | 'ready' | 'draft'
export type HomeRunStatus = 'failed' | 'running' | 'latest'

/** A pull request or CI card: the repositories it follows and what it shows of them. */
export type HomeGithubCard =
  | { id: string; kind: 'pulls'; repos: HomeRepo[]; statuses: HomePullStatus[] }
  | { id: string; kind: 'ci'; repos: HomeRepo[]; statuses: HomeRunStatus[] }

/** A retired Dashboard pin: never drawn, but the server's layout still requires `panels`. */
export type HomePanel = { dashboardId: string; panelId: string }

/** A Board runner pinned to home: the item it writes, on its Board. */
export type HomeRunner = { boardId: string; itemId: string }

/**
 * What the home page shows: the team activity card, the repositories each
 * GitHub card follows (a card with none is hidden) and the Board runners
 * pinned as cards of their own.
 */
export type HomeLayout = {
  team: boolean
  /** Pull request and CI cards; there can be any number of each. */
  github: HomeGithubCard[]
  panels: HomePanel[]
  /** Pinned Board runners; absent until the first one is pinned. */
  runners?: HomeRunner[]
  /** Metric cards, each with its own range and scope. */
  metrics?: HomeMetricCard[]
  /** Where each card sits, in grid units; a card without an entry goes last. */
  grid?: HomeGridItem[]
  /** Set once card sizes are fitted to their content; see fitOldSizes. */
  gridVersion?: number
}

/** A card's place on the home grid: `i` is the card's key, the rest grid units. */
export type HomeGridItem = { i: string; x: number; y: number; w: number; h: number }

/** The caller's own layout and the team default; either is null when unset. */
export type HomeLayouts = { personal: HomeLayout | null; team: HomeLayout | null }

/** Each runtime's fallback, by runtime id: where its conversations move when it runs out or breaks. */
export type RuntimeFallback = { fallbacks: Record<string, string> }

export type TeamActivityRange = '1d' | '7d' | '30d'

/** `me` counts the viewer's own sessions, `team` everyone's. */
export type AgentStatsScope = 'me' | 'team'

/** The viewer's IANA time zone goes along, so days and hours are local to them. */
export type AgentStatsQuery = { range: TeamActivityRange; scope: AgentStatsScope; timeZone: string }

/** A session a card may name and open; null when it is not the viewer's to see. */
export type AgentStatsSession = { id: string; title: string } | null

export type AgentStatTotals = {
  /** Summed turn time; sessions running side by side add up. */
  agentMs: number
  turns: number
  /** Sessions started, sub-agents not included. */
  sessions: number
  subAgents: number
  /** Pull requests linked to a session. */
  prsOpened: number
  prsMerged: number
  /** Merged between midnight and 7 in the viewer's time zone. */
  prsMergedOvernight: number
}

/** What the home metric cards show for one range and scope. */
export type AgentStats = {
  range: TeamActivityRange
  scope: AgentStatsScope
  timeZone: string
  current: AgentStatTotals
  /** The same totals for the period of the same length just before. */
  previous: AgentStatTotals
  streak: { current: number; best: number; lookbackDays: number }
  longest: { ms: number; startedAt: string; session: AgentStatsSession } | null
  /** The session that started the most sub-agents. */
  fanOut: { count: number; session: AgentStatsSession } | null
  /** The most turns running at once. */
  peak: { count: number; at: string } | null
  runtimes: { runtime: AgentProvider | null; agentMs: number }[]
  /** Only the most recently active sessions were read, so the numbers may be low. */
  capped: boolean
}

export type HomeMetricKind =
  'agent-time' | 'sessions' | 'pull-requests' | 'streak' | 'longest-run' | 'runtime-mix'

/** A metric card on the home page, with its own range and scope. */
export type HomeMetricCard = {
  id: string
  kind: HomeMetricKind
  range: TeamActivityRange
  scope: AgentStatsScope
}

/** Who ran which sessions in each slot of a range, oldest slot first. */
export type TeamActivity = {
  range: TeamActivityRange
  slotMinutes: number
  start: string
  sessions: { id: string; title: string | null; runtime: AgentProvider | null }[]
  /** Every current member, busiest first. */
  members: {
    id: string
    name: string
    avatarURL: string
    /** Per slot, the member's sessions running in it, as indexes into `sessions`. */
    slots: number[][]
  }[]
}
