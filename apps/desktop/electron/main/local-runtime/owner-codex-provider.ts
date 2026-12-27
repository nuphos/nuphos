// The custom model provider the user's terminal Codex already uses, for the computer's own Codex
// runtime to start with (#7889), as the computer's own Claude Code takes the terminal's gateway
// (owner-gateway.ts).

import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { OWNER_LOGIN_OFF } from './owner-login.ts'

const ROOT_BEGIN = '# Terminal model provider (begin)'
const ROOT_END = '# Terminal model provider (end)'
const TABLE_BEGIN = '# Terminal model provider table (begin)'
const TABLE_END = '# Terminal model provider table (end)'

/** Codex's own providers, which need no table of the user's. */
const BUILT_IN = new Set(['openai', 'oss', 'ollama', 'lmstudio'])
/**
 * The root keys taken along with the provider: which one to use, the model it serves, and the
 * catalog that lists its models for a provider whose `/models` returns none.
 */
const ROOT_KEYS = new Set(['model_provider', 'model', 'model_catalog_json'])

export type OwnerCodexProvider = {
  /** `model_provider`, `model` and `model_catalog_json`, as the terminal's config.toml writes them. */
  root: string[]
  /**
   * The `[model_providers.<id>]` table and its subtables, headers included, as written, without
   * its `env_http_headers`.
   */
  table: string[]
  /** The variable its `env_key` names, which holds the key; undefined when it uses auth.json. */
  envKey?: string
}

const isHeader = (line: string) => /^\[\[?[^\]]+\]\]?\s*(?:#.*)?$/u.test(line.trim())
const keyOf = (line: string) =>
  /^\s*([A-Za-z0-9_-]+|"[^"]*"|'[^']*')\s*=/u.exec(line)?.[1]?.replace(/["']/gu, '')
/** A basic string without escapes, or a literal string in single quotes. */
const stringValue = (line: string | undefined) => {
  const match = line && /=\s*(?:"([^"\\]*)"|'([^']*)')\s*(?:#.*)?$/u.exec(line)

  return match ? (match[1] ?? match[2]) : undefined
}

/**
 * The `model_catalog_json` path as Codex reads it: a basic string with its escapes decoded (a
 * Windows path writes each backslash as `\\`), or a literal string. Null when the value cannot be
 * read, so the key is dropped rather than copied with a path that would not resolve.
 */
function catalogPath(line: string): string | null {
  // Anchored to the key's own `=`, so an `=` inside a trailing comment is not read as the value.
  const literal = /^[^=]*=\s*'([^']*)'\s*(?:#.*)?$/u.exec(line)?.[1]

  if (literal !== undefined) return literal
  const basic = /^[^=]*=\s*("(?:[^"\\]|\\.)*")\s*(?:#.*)?$/u.exec(line)?.[1]

  if (!basic) return null
  try {
    // TOML's basic-string escapes are JSON's, plus \UXXXXXXXX. Escapes are read in pairs, so the
    // `\U` after an escaped backslash (`C:\\Users`) stays a backslash followed by `U`.
    const decoded: unknown = JSON.parse(
      basic.replace(/\\(?:U([0-9A-Fa-f]{8})|.)/gu, (escape, hex?: string) =>
        hex === undefined
          ? escape
          : JSON.stringify(String.fromCodePoint(Number.parseInt(hex, 16))).slice(1, -1),
      ),
    )

    return typeof decoded === 'string' ? decoded : null
  } catch {
    return null
  }
}

/** `~` and `~/...` (or `~\\...`), which Codex expands to the user's home before resolving. */
const HOME_RELATIVE = /^~(?:$|[/\\])/u

/**
 * The provider id in a `[model_providers.<id>]` header, quoted or bare, and the rest of the path
 * when the header is one of that table's subtables, such as `.http_headers`.
 */
function tableId(line: string): { id: string; sub?: string } | undefined {
  const text = line.trim()
  const close = text.indexOf(']')
  const after = text.slice(close + 1).trim()

  if (!text.startsWith('[') || close === -1 || (after && !after.startsWith('#'))) return
  const header = text.slice(1, close).trim()

  if (!header.startsWith('model_providers')) return
  const dotted = header.slice('model_providers'.length).trimStart()

  if (!dotted.startsWith('.')) return
  const at = dotted.slice(1).trimStart()
  const quote = ['"', "'"].find((mark) => at.startsWith(mark))
  const end = quote ? at.indexOf(quote, 1) : (/^[\w-]+/u.exec(at)?.[0].length ?? 0)
  const id = quote ? at.slice(1, end) : at.slice(0, end)
  const sub = at.slice(quote ? end + 1 : end).trim()

  if (!id || (quote && end === -1)) return

  return sub ? { id, sub } : { id }
}

/**
 * `env_http_headers` names variables whose values Codex sends as headers. Only `env_key` is passed
 * to the agent's process, so a copy would send the header empty: it stays out, as a key, a dotted
 * key or a subtable.
 */
const ENV_HEADERS_KEY = /^\s*["']?env_http_headers["']?\s*[.=]/u
const ENV_HEADERS_SUB = /^\.\s*["']?env_http_headers["']?\s*(?:\.|$)/u

/** The table's lines without its `env_http_headers`, in any of the forms TOML allows. */
function withoutEnvHeaders(table: string[], id: string): string[] {
  let skipping = false

  return table.filter((line) => {
    if (isHeader(line)) {
      const sub = tableId(line)?.id === id ? tableId(line)?.sub : undefined

      skipping = Boolean(sub && ENV_HEADERS_SUB.test(sub))

      return !skipping
    }

    return !skipping && !ENV_HEADERS_KEY.test(line)
  })
}

/**
 * The terminal config.toml's custom provider: the root `model_provider` naming a provider that is
 * not built in, and its `[model_providers.<id>]` table with a `base_url`. Only these lines are
 * read, so its MCP servers, profiles, instructions and other settings stay out. Undefined when the
 * file sets no such provider, or writes it in a form this does not read (an inline table).
 */
export function ownerCodexProvider(
  contents: string,
  ownerHome?: string,
): OwnerCodexProvider | undefined {
  const lines = contents.split(/\r?\n/u)
  const first = lines.findIndex(isHeader)
  const rootLines = first === -1 ? lines : lines.slice(0, first)
  const root = rootLines
    .filter((line) => ROOT_KEYS.has(keyOf(line) ?? ''))
    .flatMap((line) => {
      if (keyOf(line) !== 'model_catalog_json') return [line]
      const catalog = catalogPath(line)

      if (catalog === null) return []
      // Codex runs with the user's real HOME, so a `~` path names the same file as in the terminal.
      // A relative path means the terminal's Codex home, not the one it is copied into.
      if (!ownerHome || HOME_RELATIVE.test(catalog) || path.isAbsolute(catalog)) return [line]

      return [`model_catalog_json = ${JSON.stringify(path.resolve(ownerHome, catalog))}`]
    })
  const id = stringValue(root.find((line) => keyOf(line) === 'model_provider'))

  if (!id || BUILT_IN.has(id)) return
  const start = lines.findIndex((line) => {
    const header = tableId(line)

    return header?.id === id && !header.sub
  })

  if (start === -1) return
  // The table goes on through its own subtables, such as `http_headers` written as a table.
  const next = lines.findIndex(
    (line, index) => index > start && isHeader(line) && tableId(line)?.id !== id,
  )
  const table = withoutEnvHeaders(lines.slice(start, next === -1 ? lines.length : next), id)

  while (table.length > 1 && !table.at(-1)?.trim()) table.pop()
  if (!stringValue(table.find((line) => keyOf(line) === 'base_url'))) return
  const envKey = stringValue(table.find((line) => keyOf(line) === 'env_key'))

  return { root, table, ...(envKey ? { envKey } : {}) }
}

/** Reads the terminal's provider from its Codex home; undefined without one or without the file. */
export function readOwnerCodexProvider(ownerHome: string): OwnerCodexProvider | undefined {
  try {
    return ownerCodexProvider(readFileSync(path.join(ownerHome, 'config.toml'), 'utf8'), ownerHome)
  } catch {
    return
  }
}

function strip(contents: string, begin: string, end: string): string {
  const from = contents.indexOf(begin)
  const to = contents.indexOf(end)

  if (from === -1 || to < from) return contents

  return contents.slice(0, from) + contents.slice(to + end.length).replace(/^\n/u, '')
}

/**
 * A Codex home's config.toml with the terminal's provider in it, or with it removed. The root keys
 * go first, as root keys must, and the table last, so neither lands inside another table.
 */
export function ownerCodexProviderConfig(
  contents: string,
  provider: OwnerCodexProvider | undefined,
): string {
  const rest = strip(strip(contents, ROOT_BEGIN, ROOT_END), TABLE_BEGIN, TABLE_END)

  if (!provider) return rest
  let body = rest

  while (body.endsWith('\n')) body = body.slice(0, -1)
  const lines = body.split(/\r?\n/u)
  const first = lines.findIndex(isHeader)
  // A second root `model_catalog_json` would make the file invalid: the home's own line wins.
  const own = (first === -1 ? lines : lines.slice(0, first)).some(
    (line) => keyOf(line) === 'model_catalog_json',
  )

  return [
    ROOT_BEGIN,
    ...provider.root.filter((line) => !own || keyOf(line) !== 'model_catalog_json'),
    ROOT_END,
    ...(body ? [body, ''] : []),
    TABLE_BEGIN,
    ...provider.table,
    TABLE_END,
    '',
  ].join('\n')
}

/**
 * The `env_key` of the terminal's provider as imported into a Codex home's config.toml, read from
 * the table between the markers. Undefined when the home carries no imported provider, which is
 * also the case once a provider saved in Nuphos or set by the host has replaced it.
 */
function importedEnvKey(config: string): string | undefined {
  let contents: string

  try {
    contents = readFileSync(config, 'utf8')
  } catch {
    return
  }
  const from = contents.indexOf(TABLE_BEGIN)
  const to = contents.indexOf(TABLE_END)

  if (!contents.includes(ROOT_BEGIN) || from === -1 || to < from) return
  const table = contents.slice(from + TABLE_BEGIN.length, to).split(/\r?\n/u)

  return stringValue(table.find((line) => keyOf(line) === 'env_key')) || undefined
}

/**
 * Brings the computer's own Codex home in line with the terminal's provider: taken when `take`
 * and the home was not signed out from Nuphos, removed otherwise. The caller passes false when a
 * provider is saved in Nuphos; a provider set by the host's variables (host-provider.ts) removes
 * the imported one afterwards when it writes its own `model_provider`.
 */
export function applyOwnerCodexProvider(home: string, ownerHome: string, take: boolean): void {
  const config = path.join(home, 'config.toml')
  const off = lstatSync(path.join(home, OWNER_LOGIN_OFF), { throwIfNoEntry: false })
  const provider = take && !off ? readOwnerCodexProvider(ownerHome) : undefined
  const current = existsSync(config) ? readFileSync(config, 'utf8') : ''
  const next = ownerCodexProviderConfig(current, provider)

  if (next !== current) writeFileSync(config, next, { mode: 0o600 })
}

/**
 * The key the imported provider reads from its `env_key`, taken from the computer's environment
 * for the agent's process. It follows what the home's config.toml actually uses, so it never
 * reads the terminal's config.toml a second time. Empty when the home carries no imported
 * provider, its table names no `env_key`, or the variable is unset.
 */
export function ownerCodexKeyEnv(home: string, env: NodeJS.ProcessEnv): Record<string, string> {
  const name = importedEnvKey(path.join(home, 'config.toml'))
  const value = name && env[name]?.trim()

  return name && value ? { [name]: value } : {}
}

/**
 * Removes the terminal's provider from a Codex home signed out from Nuphos. The home's
 * OWNER_LOGIN_OFF marker keeps it from being taken again at the next start.
 */
export function dropOwnerCodexProvider(home: string): void {
  applyOwnerCodexProvider(home, '', false)
}
