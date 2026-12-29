/**
 * OpenCode 2.x prints "opencode v2.1.4" and Oh My Pi "omp/19.8.15"; the others print the bare
 * version.
 */
export function versionOf(output: string): string | undefined {
  return output
    .split(/\s+/u)
    .find((token) => /^(?:v|omp\/)?\d+\.\d+\.\d+/u.test(token))
    ?.replace(/^(?:v|omp\/)/u, '')
}

/** False when either version is unreadable: only a version known to be older blocks a runtime. */
export function olderThan(version: string, minimum: string): boolean {
  const have = version.split('.').map(Number)

  for (const [i, part] of minimum.split('.').map(Number).entries())
    if (have[i] !== part) return (have[i] ?? 0) < part

  return false
}

/**
 * The oldest CLI each runtime starts on. Older Codex CLIs list models OpenAI no longer serves to
 * ChatGPT sign-ins, so every turn on them fails; 0.155.0 is the first release whose list has none
 * of the models seen rejected. Antigravity before 1.5.26 loads no MCP tools lazily and drops the
 * Nuphos tools that do not fit its declaration budget with no error, so they would silently be gone.
 * Oh My Pi 18.0.0 is the oldest release checked to apply the settings Nuphos starts it with.
 */
export const MIN_VERSIONS: Partial<Record<string, string>> = {
  codex: '0.155.0',
  antigravity: '1.5.26',
  omp: '18.0.0',
}
