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
 * Other users of the machine can read a command line. So on argv the servers go to
 * --mcp-config in a file only this user can read, which `remove` deletes. SDK
 * servers live in the adapter and stay in the options.
 */
export async function nuphosMcpConfigFile(options) {
  const servers = Object.entries(options.mcpServers ?? {})
  const outside = servers.filter(([, server]) => server.type !== 'sdk')
  if (options.mcpServersDelivery !== 'argv' || !outside.length)
    return { options, remove: async () => {} }
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-mcp-'))
  const file = join(dir, 'servers.json')
  await writeFile(file, JSON.stringify({ mcpServers: Object.fromEntries(outside) }), {
    mode: 0o600,
  })
  return {
    options: {
      ...options,
      mcpServers: Object.fromEntries(servers.filter(([, server]) => server.type === 'sdk')),
      extraArgs: { ...options.extraArgs, 'mcp-config': file },
    },
    remove: () => rm(dir, { recursive: true, force: true }),
  }
}

export function patchClaudeMcpDelivery(source) {
  const anchor =
    '            pathToClaudeCodeExecutable: process.env.CLAUDE_CODE_EXECUTABLE ?? (await claudeCliPath()),\n'
  if (source.split(anchor).length !== 2)
    throw new Error('Expected one Claude Code executable handoff.')
  const start =
    '        const q = query({\n            prompt: input,\n            options,\n        });\n'
  if (source.split(start).length !== 2) throw new Error('Expected one Claude query start.')
  const started = 'initializationResult = await q.initializationResult();\n'
  if (source.split(started).length !== 2) throw new Error('Expected one Claude initialization.')

  const patched = source
    .replace(
      anchor,
      () =>
        `${anchor}            ...(await nuphosMcpServersDelivery(process.env.CLAUDE_CODE_EXECUTABLE)),\n`,
    )
    // query() can throw before it hands back anything to wait on.
    .replace(start, () =>
      [
        '        const nuphosMcp = await nuphosMcpConfigFile(options);',
        '        let q;',
        '        try {',
        '            q = query({ prompt: input, options: nuphosMcp.options });',
        '        } catch (error) {',
        '            await nuphosMcp.remove();',
        // The adapter has file watchers open by now; they would outlive the failed start.
        '            settingsManager.dispose();',
        '            throw error;',
        '        }\n',
      ].join('\n'),
    )
    // Claude Code has read the file by the time it answers, or when it fails to.
    .replace(
      started,
      'initializationResult = await q.initializationResult().finally(nuphosMcp.remove);\n',
    )
  return `${nuphosMcpServersDelivery.toString()}\n${nuphosMcpConfigFile.toString()}\n${patched}`
}
