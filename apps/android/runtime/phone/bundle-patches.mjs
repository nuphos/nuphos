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
    'spawn(codexPath, ["app-server"], { env: spawnEnv })',
    'spawn(codexPath, ["app-server", ...(process.env.CODEX_CODE_MODE_HOST ? ["--code-mode-host", process.env.CODEX_CODE_MODE_HOST] : [])], { env: spawnEnv })',
    file,
  )
}

// What the MCP bridge needs to run on Android: the bundled libraries, CA roots and a writable TMPDIR.
const BRIDGE_ENV = "{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }],"

/** The MCP bridge process gets only the env the adapter lists; add what Node needs on Android. */
export function patchBridgeEnv(source, file = 'adapter') {
  return replaceOnce(
    source,
    BRIDGE_ENV,
    "{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }, ...['LD_LIBRARY_PATH', 'SSL_CERT_FILE', 'TMPDIR'].filter((k) => env[k]).map((k) => ({ name: k, value: env[k] }))],",
    file,
  )
}

export function hasBridgeEnv(source) {
  return source.includes(BRIDGE_ENV)
}

/** Android reaches app data as both /data/user/0 and /data/data, so compare real paths. */
export function patchBridgeEntry(source, file = 'mcp-http-bridge.mjs') {
  const patched = replaceOnce(
    source,
    "import { readFileSync } from 'node:fs'",
    "import { readFileSync, realpathSync } from 'node:fs'",
    file,
  )

  return replaceOnce(
    patched,
    'if (process.argv[1] === fileURLToPath(import.meta.url)) {',
    'const isMain = (() => {\n  try {\n    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))\n  } catch {\n    return false\n  }\n})()\nif (isMain) {',
    file,
  )
}
