// Adds the MCP servers' ask to an OpenCode 2.x session, right after OpenCode's own allow-all, ahead
// of every rule of the person's, so theirs still decide: the last match wins.
export default {
  id: 'nuphos.mcp-ask',
  setup: async (ctx) => {
    const asks = ctx.options.prefixes.map((prefix) => ({
      action: `${prefix}*`,
      resource: '*',
      effect: 'ask',
    }))
    let added
    // Added at the first tool call: custom agents are made after plugins are set up.
    await ctx.tool.hook('execute.before', async () => {
      added ??= ctx.agent.transform((agents) => {
        for (const { id } of agents.list())
          agents.update(id, (agent) => void agent.permissions.splice(1, 0, ...asks))
      })
      await added
    })
  },
}
