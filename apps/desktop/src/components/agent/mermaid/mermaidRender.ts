import { mermaid as mermaidPlugin } from '@streamdown/mermaid'

export type MermaidTheme = 'light' | 'dark'
export type MermaidDiagram = { svg: string; width: number; height: number }

export const MERMAID_SOURCE_MAX = 100_000
const DEFAULT_SIZE = { width: 640, height: 360 }
const MAX_CACHE = 32
const VIEWBOX_ATTR_RE = /\bviewBox\s*=\s*["']([^"']+)["']/i
const WIDTH_RE = /<svg\b[^>]*\bwidth\s*=\s*["'](\d+(?:\.\d+)?)(?:px)?["']/i
const HEIGHT_RE = /<svg\b[^>]*\bheight\s*=\s*["'](\d+(?:\.\d+)?)(?:px)?["']/i
const ID_ATTR_RE = /\bid=(["'])([^"']+)\1/g
const URL_REF_RE = /\burl\((["']?)#([^)"']+)\1\)/g
const HREF_REF_RE = /(\b(?:xlink:)?href=)(["'])#([^"']+)\2/g
const ARIA_REF_RE = /(\baria-(?:labelledby|describedby)=)(["'])([^"']+)\2/g
const STYLE_BLOCK_RE = /<style\b[^>]*>[\s\S]*?<\/style>/gi
const HASH_TOKEN_RE = /#([a-zA-Z0-9_-]+)/g

// `null` caches a failed render so remounts do not re-parse invalid syntax.
const cache = new Map<string, MermaidDiagram | null>()
let renderQueue: Promise<unknown> = Promise.resolve()
let renderCounter = 0

function positiveSize(width: number, height: number) {
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    ? { width, height }
    : null
}

export function parseSvgSize(svg: string): { width: number; height: number } {
  const viewBox = VIEWBOX_ATTR_RE.exec(svg)

  if (viewBox) {
    const parts = viewBox[1].trim().split(/[\s,]+/)

    if (parts.length === 4) {
      const parsed = positiveSize(Number(parts[2]), Number(parts[3]))

      if (parsed) return parsed
    }
  }
  const w = WIDTH_RE.exec(svg)
  const h = HEIGHT_RE.exec(svg)

  if (w && h) {
    const parsed = positiveSize(Number(w[1]), Number(h[1]))

    if (parsed) return parsed
  }

  return DEFAULT_SIZE
}

export function scopeSvgIds(svg: string, suffix: string): string {
  const clean = suffix.replace(/[^a-zA-Z0-9_-]/g, '')

  if (!clean) return svg
  const ids = new Set<string>()

  for (const match of svg.matchAll(ID_ATTR_RE)) ids.add(match[2])
  if (ids.size === 0) return svg

  const rename = (id: string) => (ids.has(id) ? `${id}-${clean}` : id)

  return svg
    .replace(ID_ATTR_RE, (_m, q: string, id: string) => `id=${q}${id}-${clean}${q}`)
    .replace(URL_REF_RE, (_m, q: string, id: string) => `url(${q}#${rename(id)}${q})`)
    .replace(
      HREF_REF_RE,
      (_m, attr: string, q: string, id: string) => `${attr}${q}#${rename(id)}${q}`,
    )
    .replace(ARIA_REF_RE, (_m, attr: string, q: string, list: string) => {
      const next = list
        .split(/\s+/)
        .map((token) => rename(token))
        .join(' ')

      return `${attr}${q}${next}${q}`
    })
    .replace(STYLE_BLOCK_RE, (block) =>
      block.replace(HASH_TOKEN_RE, (_m, id: string) => `#${rename(id)}`),
    )
}

export function acceptsMermaidSource(source: string): boolean {
  const trimmed = source.trim()

  return trimmed.length > 0 && source.length <= MERMAID_SOURCE_MAX
}

function storeCache(key: string, entry: MermaidDiagram | null) {
  if (cache.size >= MAX_CACHE) {
    const oldest = cache.keys().next().value

    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, entry)
}

export function getCachedMermaidDiagram(
  source: string,
  theme: MermaidTheme,
): MermaidDiagram | null | undefined {
  return cache.get(`${theme}\0${source}`)
}

export function renderMermaidDiagram(source: string, theme: MermaidTheme): Promise<MermaidDiagram> {
  if (!acceptsMermaidSource(source)) return Promise.reject(new Error('Invalid Mermaid source'))
  const key = `${theme}\0${source}`
  const cached = cache.get(key)

  if (cached) return Promise.resolve(cached)
  if (cached === null) return Promise.reject(new Error('Invalid Mermaid source'))

  const job = renderQueue
    .catch(() => null)
    .then(async () => {
      const hit = cache.get(key)

      if (hit) return hit
      if (hit === null) throw new Error('Invalid Mermaid source')
      const id = `nuphos-mermaid-${String(++renderCounter)}`
      const instance = mermaidPlugin.getMermaid({
        startOnLoad: false,
        securityLevel: 'strict',
        suppressErrorRendering: true,
        theme: theme === 'light' ? 'default' : 'dark',
        fontFamily: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
      })

      try {
        const { svg } = await instance.render(id, source)
        const diagram = { svg, ...parseSvgSize(svg) }

        storeCache(key, diagram)

        return diagram
      } catch (error) {
        storeCache(key, null)
        throw error
      } finally {
        if (typeof document !== 'undefined') document.getElementById(`d${id}`)?.remove()
      }
    })

  renderQueue = job

  return job
}
