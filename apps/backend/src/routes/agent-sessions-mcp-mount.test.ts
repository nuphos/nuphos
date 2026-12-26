import { describe, expect, test } from 'bun:test'

describe('agent-sessions runtime mounts', () => {
  test('MCP and native-skill APIs sit under the team-scoped member gate', async () => {
    const source = await Bun.file(new URL('./agent-sessions.ts', import.meta.url)).text()
    const servers = await Bun.file(
      new URL('../lib/claude-code-preview/credentials-mcp.ts', import.meta.url),
    ).text()

    expect(source).toContain("teamScoped.handle('agentSessions.teams.mcp.create', ")
    expect(source).toContain("teamScoped.handle('agentSessions.teams.mcpTools.create', ")
    expect(source).toContain(
      "teamScoped.handle('agentSessions.teams.mcpTools.list', (c) => sseUnsupported(c))",
    )
    expect(source.indexOf('teamScoped.use(requireTeamMember())')).toBeLessThan(
      source.indexOf("teamScoped.handle('agentSessions.teams.mcpTools.create'"),
    )
    expect(servers).toContain("name: 'nuphos-tools',")
    expect(servers).toContain(': `${mount}/mcp-tools`')
  })
})
