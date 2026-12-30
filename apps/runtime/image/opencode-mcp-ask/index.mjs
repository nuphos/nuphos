// What an OpenCode 2.x session cannot be told in config, read after the person's own, because 2.x
// shows no config to write their rules again from. It works on each agent's flat list of rules,
// where the last match wins. The MCP servers' ask goes right after OpenCode's own allow-all, ahead
// of every rule of the person's, so theirs still decide. The content Nuphos adds asks for the
// shell, edits and web fetches, over the rules read before it, so their `deny` is written again
// right after that ask.

// The tools of OpenCode's own that ask, and the resource that marks the ask Nuphos wrote for one.
const BUILT_IN = ['bash', 'shell', 'edit', 'webfetch']
const OURS = '**'

// A rule's action is an OpenCode wildcard over tool names.
const names = (action, tool) => {
  const source = action
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replaceAll('*', '.*')
    .replaceAll('?', '.')
  return new RegExp(`^${source}$`, 's').test(tool)
}

// Every rule read before the ask is repeated after it, in order and `allow` as `ask`: what was
// denied stays denied, unless a later rule of theirs takes that back.
const keepingDenials = (rules) =>
  rules.flatMap((ask, at) => {
    if (ask.resource !== OURS || !BUILT_IN.includes(ask.action)) return [ask]
    const before = rules
      .slice(0, at)
      .filter((rule) => rule.resource !== OURS && names(rule.action, ask.action))
      .map(({ resource, effect }) => ({
        action: ask.action,
        resource,
        effect: effect === 'deny' ? 'deny' : 'ask',
      }))
    return [ask, ...before]
  })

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
          agents.update(id, (agent) => {
            agent.permissions.splice(1, 0, ...asks)
            agent.permissions.splice(0, Infinity, ...keepingDenials(agent.permissions))
          })
      })
      await added
    })
  },
}
