/**
 * Claude Agent SDK 0.3.333 sends MCP servers over stdin, which Claude Code reads
 * only from 2.1.326 on. The bundled Claude Code always matches the SDK, but a
 * computer runs the Claude Code its owner installed (CLAUDE_CODE_EXECUTABLE).
 * Keep that one on --mcp-config when it is older, or when its version cannot be
 * read, since argv works with every version. The answer is kept per path until
 * the runtime restarts, so a Claude Code downgraded in place below 2.1.326 fails
 * until then.
 */
export async function nuphosMcpServersDelivery(executable, run) {
  if (!executable) return {}
  globalThis.nuphosMcpDeliveryByExecutable ??= new Map()
  const known = globalThis.nuphosMcpDeliveryByExecutable
  if (!known.has(executable))
    known.set(
      executable,
      (async () => {
        try {
          const read =
            run ??
            (async (file) => {
              const { execFile } = await import('node:child_process')
              const { promisify } = await import('node:util')
              return (await promisify(execFile)(file, ['--version'], { timeout: 10000 })).stdout
            })
          const [major, minor, patch] = (
            /^(\d+)\.(\d+)\.(\d+) \(Claude Code\)$/m.exec(await read(executable)) ?? []
          )
            .slice(1)
            .map(Number)
          const current = major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch >= 326)))
          return current ? {} : { mcpServersDelivery: 'argv' }
        } catch {
          return { mcpServersDelivery: 'argv' }
        }
      })(),
    )
  return known.get(executable)
}

/**
 * Other users of the machine can read a command line, but not an environment. So
 * on argv each server's env and header values are left as ${VAR} references,
 * which Claude Code fills in from its own environment.
 */
export function nuphosKeepMcpValuesOffArgv(options) {
  if (options.mcpServersDelivery !== 'argv') return options
  const values = {}
  const reference = (value) => {
    if (!value) return value
    const name = `NUPHOS_MCP_VALUE_${Object.keys(values).length}`
    // Claude Code fills `${VAR}` references in the config, not ones inside what it reads.
    values[name] = value.replace(/\$\{([^}]+)\}/g, (match, inner) => {
      const [variable, fallback] = inner.split(':-', 2)
      return options.env?.[variable] ?? fallback ?? match
    })
    return `\${${name}}`
  }
  const referenced = (server) =>
    Object.fromEntries(
      Object.entries(server).map(([key, value]) => [
        key,
        (key === 'env' || key === 'headers') && value
          ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, reference(v)]))
          : value,
      ]),
    )
  const mcpServers = Object.fromEntries(
    Object.entries(options.mcpServers).map(([name, server]) => [name, referenced(server)]),
  )
  return { ...options, mcpServers, env: { ...options.env, ...values } }
}

export function patchClaudeMcpDelivery(source) {
  const anchor =
    '            pathToClaudeCodeExecutable: process.env.CLAUDE_CODE_EXECUTABLE ?? (await claudeCliPath()),\n'
  if (source.split(anchor).length !== 2)
    throw new Error('Expected one Claude Code executable handoff.')
  const start = '            options,\n        });\n'
  if (source.split(start).length !== 2) throw new Error('Expected one Claude query start.')

  const patched = source
    .replace(
      anchor,
      () =>
        `${anchor}            ...(await nuphosMcpServersDelivery(process.env.CLAUDE_CODE_EXECUTABLE)),\n`,
    )
    .replace(start, '            options: nuphosKeepMcpValuesOffArgv(options),\n        });\n')
  return `${nuphosMcpServersDelivery.toString()}\n${nuphosKeepMcpValuesOffArgv.toString()}\n${patched}`
}
