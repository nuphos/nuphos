// What an OpenCode 2.x session cannot be told in config, read after the person's own, because 2.x
// shows no config to write their rules again from. It works on each agent's flat list of rules,
// where the last match wins. The MCP servers' ask goes right after OpenCode's own allow-all, ahead
// of every rule of the person's, so theirs still decide. The content Nuphos adds asks for the
// shell, edits and web fetches, over the rules read before it, so their `deny` is written again
// right after that ask.
//
// It also starts the session's MCP servers. The ones ACP opens a session with are connected one at a
// time before the session opens, so a few slow ones outlast the client's wait (#9124). Those a
// plugin adds start together and do not hold the session; ACP then finds them there already.

import { readFile, rm } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

// How long a prompt waits for them. OpenCode gives a connection 30 s, and an HTTP server can take two.
const SERVERS_MS = 60_000

// The tools of OpenCode's own that ask.
const BUILT_IN = ['bash', 'shell', 'edit', 'webfetch']

// A rule's action is an OpenCode wildcard over tool names.
const names = (action, tool) => {
  const source = action
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replaceAll('*', '.*')
    .replaceAll('?', '.')
  return new RegExp(`^${source}$`, 's').test(tool)
}

// Every rule read before the ask is repeated after it, in order and `allow` as `ask`: what was
// denied stays denied, unless a later rule of theirs takes that back. The content's ask is the one
// with the resource Nuphos gave it.
const keepingDenials = (rules, mark) => {
  const ours = (rule) =>
    rule.resource === mark && rule.effect === 'ask' && BUILT_IN.includes(rule.action)
  return rules.flatMap((ask, at) => {
    if (!ours(ask)) return [ask]
    const before = rules
      .slice(0, at)
      .filter((rule) => !ours(rule) && names(rule.action, ask.action))
      .map(({ resource, effect }) => ({
        action: ask.action,
        resource,
        effect: effect === 'deny' ? 'deny' : 'ask',
      }))
    return [ask, ...before]
  })
}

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
            agent.permissions.splice(
              0,
              Infinity,
              ...keepingDenials(agent.permissions, ctx.options.ask),
            )
          })
      })
      await added
    })
    // The shim's offerOpenCodeServers writes them for this one reading.
    const servers = await readFile(ctx.options.servers, 'utf8').then(JSON.parse, () => ({}))
    await rm(ctx.options.servers, { force: true }).catch(() => {})
    // An early 2.x may have no such API: ACP connects them there, as before.
    if (!Object.keys(servers).length || !ctx.mcp?.transform || !ctx.session?.hook) return
    await ctx.mcp.transform((mcp) => {
      // The person's own server of that name stays theirs until ACP says otherwise.
      for (const [name, server] of Object.entries(servers))
        if (!mcp.get(name)) mcp.set(name, server)
    })
    // OpenCode gives them 2 s before the first model request, which would go without their tools.
    // The person's other servers are not waited for: they never held a session.
    const until = Date.now() + SERVERS_MS
    const connecting = async () =>
      Date.now() < until &&
      (await ctx.mcp.list()).data.some(
        ({ name, status }) => name in servers && status.status === 'pending',
      )
    await ctx.session.hook('prompt', async () => {
      if (!(await connecting())) return
      while (await connecting()) await sleep(100)
      // An earlier 2.x offers a server's tools 100 ms after it connects.
      await sleep(200)
    })
  },
}
