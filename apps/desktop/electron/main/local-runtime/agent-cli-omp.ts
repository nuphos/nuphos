import path from 'node:path'

type Run = (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string>

/** `omp models --json` lists only the models of providers it is signed in to: none before a login. */
export function parseOmpModels(output: string): { loggedIn: boolean | null } {
  const line = output.split(/\r?\n/u).find((text) => text.startsWith('{'))

  try {
    const { models } = JSON.parse(line ?? '') as { models?: unknown }

    return { loggedIn: Array.isArray(models) ? models.length > 0 : null }
  } catch {
    return { loggedIn: null }
  }
}

/** Its logins are in an encrypted database that is there signed in or not, so ask the CLI. */
export function ompLogin(
  run: Run,
  file: string,
  runtimeEnv: NodeJS.ProcessEnv,
  agentHome: string,
): Promise<{ loggedIn: boolean | null }> {
  const env = { ...runtimeEnv, PI_CODING_AGENT_DIR: path.join(agentHome, '.omp', 'agent') }

  return run(file, ['models', '--json'], env).then(parseOmpModels, () => ({ loggedIn: null }))
}
