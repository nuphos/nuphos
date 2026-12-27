/** An AI tool connected to the account over MCP, as GET /auth/mcp-connections lists it. */
export type ConnectedTool = {
  id: string
  /** The name the tool gave itself. */
  name: string | null
  /** Where it signs in from; null when unknown or `local`. */
  host: string | null
  /** It runs on a computer. */
  local: boolean
  /** Null when it connected before the date was recorded. */
  connectedAt: string | null
  lastUsedAt: string
}
