import type { AgentClientMeta } from '@/lib/agent/db'
import type { CliTokenPrincipal } from '@/lib/identity/cli-tokens'
import type { Principal } from '@/lib/identity/principal'
import type { McpScope } from '@/lib/oauth/metadata'
import type { McpGrantRef } from '@/lib/oauth/connections'
import type { AuthVariables } from '@/middleware/auth'

export type McpVariables = AuthVariables & {
  mcpGrant: McpGrantRef | undefined
  mcpScopes: readonly McpScope[] | undefined
}

export type McpCallContext = {
  userId: string
  /** What signed in, and the person when it was them. */
  principal: Principal
  /** OAuth scopes on an OAuth access token; undefined for session and CLI tokens. */
  scopes?: readonly McpScope[]
  // Who is calling: the OAuth client registration (Claude Code, Codex, …) when
  // the caller came through the OAuth flow, else just the HTTP User-Agent.
  client?: AgentClientMeta
  // The CLI token the caller signed in with. A run it starts gets this token, not a
  // new one for the person, so a Bot's run stays within the Bot's limits.
  cliToken?: { principal: CliTokenPrincipal; token: string }
}
