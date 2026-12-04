/**
 * Claude Agent SDK 0.3.333 sends MCP servers over stdin, which Claude Code reads
 * only from 2.1.326 on. The bundled Claude Code always matches the SDK, but a
 * computer runs the Claude Code its owner installed (CLAUDE_CODE_EXECUTABLE).
 * Keep that one on --mcp-config when it is older, or when its version cannot be
 * read, since argv works with every version. On argv each server's env and
 * headers are on the command line, where other users of the machine can read
 * them; that is how every Claude Code got them before SDK 0.3.333, and now only
 * an outdated one does. The answer is kept per path until the runtime restarts,
 * so a Claude Code downgraded in place below 2.1.326 fails until then.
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

export function patchClaudeMcpDelivery(source) {
  const anchor =
    '            pathToClaudeCodeExecutable: process.env.CLAUDE_CODE_EXECUTABLE ?? (await claudeCliPath()),\n'
  if (source.split(anchor).length !== 2)
    throw new Error('Expected one Claude Code executable handoff.')

  return `${nuphosMcpServersDelivery.toString()}\n${source.replace(
    anchor,
    () =>
      `${anchor}            ...(await nuphosMcpServersDelivery(process.env.CLAUDE_CODE_EXECUTABLE)),\n`,
  )}`
}
