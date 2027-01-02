// Changes the phone makes to the desktop Local runtime files (apps/desktop/local-runtime/prepare.mjs)
// it ships in bundle.zip. Each one fails loudly when its anchor moves, as the desktop patches do.

function replaceOnce(source, anchor, replacement, file) {
  if (source.split(anchor).length !== 2)
    throw new Error(`Phone bundle patch anchor moved in ${file}: ${anchor.slice(0, 80)}`)

  return source.replace(anchor, () => replacement)
}

/** codex-acp starts `codex app-server`; on the phone it also gets the bundled code mode host. */
export function patchCodexAppServer(source, file = 'codex-acp') {
  return replaceOnce(
    source,
    'spawn(codexPath, ["app-server", ...args], { env: spawnEnv })',
    'spawn(codexPath, ["app-server", ...(process.env.CODEX_CODE_MODE_HOST ? ["--code-mode-host", process.env.CODEX_CODE_MODE_HOST] : []), ...args], { env: spawnEnv })',
    file,
  )
}
