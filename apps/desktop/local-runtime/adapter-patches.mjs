import { nuphosBoxDesktopMcpServers } from './box-desktop-mcp.mjs'
import { nuphosAuthorizeComputerUse } from './computer-use-permission.mjs'
import { nuphosDesktopClaudeEnv } from './claude-session-env.mjs'
import { nuphosOfferTeamSkills, nuphosSkillsTreeIntact } from './skills-plugin.mjs'
import { nuphosReloadSkillPlugins } from './skills-reload.mjs'
import { nuphosLocalSyncSkills } from './skills-sync.mjs'

const CODEX_HANDOFF = /nuphosBridgeMcpServers\(request\.mcpServers( \?\? \[\])?\)/gu

function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2)
    throw new Error(`Desktop adapter patch anchor moved: ${anchor.slice(0, 80)}`)

  return source.replace(anchor, () => replacement)
}

/**
 * Runs after nuphos-runtime's own patch. The image keeps its MCP bridge and
 * skills sync at fixed Linux paths; on a desktop both live beside the adapter,
 * and the bridge runs on Electron's own Node.
 */
/**
 * The MCP bridge beside the adapter. It runs on Electron's own Node because the
 * bridge config passes ELECTRON_RUN_AS_NODE on from the adapter's env.
 */
export function patchDesktopBridge(source) {
  return replaceOnce(
    source,
    "args: ['/opt/nuphos-runtime/mcp-http-bridge.mjs', server.url],",
    "args: [env.NUPHOS_MCP_BRIDGE ?? '/opt/nuphos-runtime/mcp-http-bridge.mjs', server.url],",
  )
}

/**
 * The image's ACP shim, for Grok Build, OpenCode and DeepSeek Harness: the same bridge as the
 * adapters (in its own module), and the desktop's skills sync.
 */
export function patchDesktopShim(source) {
  let patched = replaceOnce(
    source,
    'await nuphosSyncRuntimeSkills(message.params)',
    'await nuphosLocalSyncSkills(message.params)',
  )

  // The same `nuphos-desktop` server as Claude's and Codex's, only for the runtimes verified
  // with it. Added before the provider's own hooks read the list, so its rules cover it too.
  patched = replaceOnce(
    patched,
    'const opened = spec.opened?.(message.params, agentHome(runtimeEnv))',
    'if (provider === "opencode" && message.params?.mcpServers)\n      message = { ...message, params: { ...message.params, mcpServers: nuphosBoxDesktopMcpServers(message.params.mcpServers, context?.env, runtimeEnv) } }\n    const opened = spec.opened?.(message.params, agentHome(runtimeEnv))',
  )

  // Appended: a declaration hoists, and the shim's #! line has to stay first.
  return `${patched}\n${nuphosLocalSyncSkills.toString()}\n${nuphosBoxDesktopMcpServers.toString()}\n`
}

export function patchDesktopAdapter(source, provider) {
  let patched = patchDesktopBridge(source)
  if (!patched.includes('await nuphosSyncRuntimeSkills(params);'))
    throw new Error('Desktop adapter patch anchor moved: skills sync')
  patched = patched.replaceAll(
    'await nuphosSyncRuntimeSkills(params);',
    'await nuphosLocalSyncSkills(params);',
  )
  if (provider === 'claude-code') {
    // A Linux Box gives every session a `nuphos-desktop` server on the Box's desktop.
    patched = replaceOnce(
      patched,
      'for (const server of nuphosBridgeMcpServers(params.mcpServers)) {',
      'for (const server of nuphosBoxDesktopMcpServers(nuphosBridgeMcpServers(params.mcpServers), params._meta?.claudeCode?.options?.env, process.env)) {',
    )
    patched = replaceOnce(
      patched,
      'const isolated = nuphosSessionHomeEnv(sessionEnv, runtimeEnv)',
      'const isolated = nuphosDesktopClaudeEnv(nuphosSessionHomeEnv(sessionEnv, runtimeEnv), runtimeEnv)',
    )
    patched = replaceOnce(
      patched,
      '...nuphosSessionHomeEnv(userProvidedOptions?.env),',
      '...nuphosDesktopClaudeEnv(nuphosSessionHomeEnv(userProvidedOptions?.env)),',
    )
    // A turn that changed a team skill (skill_create) shows it in the `/` menu as it
    // ends, not only once the next prompt re-syncs.
    patched = replaceOnce(
      patched,
      'async prompt(params) {\n        if (!params.nuphosSteer) await globalThis.nuphosRefreshSkills?.(this, params);',
      'async prompt(params) {\n        try {\n            return await this.nuphos_promptTurn(params);\n        } finally {\n            void globalThis.nuphosRefreshSkills?.(this, params, true);\n        }\n    }\n    async nuphos_promptTurn(params) {\n        if (!params.nuphosSteer) await globalThis.nuphosRefreshSkills?.(this, params);',
    )
  }
  if (provider === 'codex') {
    patched = replaceOnce(
      patched,
      'async handleElicitation(params) {\n    try {',
      'async handleElicitation(params) {\n    try {\n      await nuphosAuthorizeComputerUse(params, this.cancellationSignal);',
    )
    // The same `nuphos-desktop` server as Claude's, at each of Codex's three session handoffs.
    const handoffs = patched.match(CODEX_HANDOFF)?.length ?? 0

    if (handoffs !== 3) throw new Error('Desktop adapter patch anchor moved: Codex MCP servers')
    // The injected server takes the session's HOME from the runtime patch's inlined helper.
    if (!patched.includes('function nuphosSessionHomeEnv('))
      throw new Error('Desktop adapter patch anchor moved: Codex nuphosSessionHomeEnv')
    patched = patched.replace(
      CODEX_HANDOFF,
      (_, fallback = '') =>
        `nuphosBoxDesktopMcpServers(nuphosBridgeMcpServers(request.mcpServers${fallback}), request._meta?.['ai.nuphos/codex']?.env, process.env)`,
    )
  }
  const shebang = /^#![^\n]*\n/u.exec(patched)?.[0] ?? ''

  const claudeEnv =
    provider === 'claude-code'
      ? `import { constants as nuphosDesktopFs, mkdirSync as nuphosDesktopMkdir, writeFileSync as nuphosDesktopWrite } from 'node:fs';\nimport { join as nuphosDesktopJoin } from 'node:path';\n${nuphosDesktopClaudeEnv.toString()}\n${nuphosBoxDesktopMcpServers.toString()}\n${nuphosSkillsTreeIntact.toString()}\n${nuphosOfferTeamSkills.toString()}\n${nuphosReloadSkillPlugins.toString()}\n`
      : ''

  const computerUse =
    provider === 'codex'
      ? `${nuphosAuthorizeComputerUse.toString()}\n${nuphosBoxDesktopMcpServers.toString()}\n`
      : ''

  return `${shebang}${computerUse}${claudeEnv}${nuphosLocalSyncSkills.toString()}\n${patched.slice(shebang.length)}`
}
