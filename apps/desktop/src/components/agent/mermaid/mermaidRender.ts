import { mermaid as mermaidPlugin } from '@streamdown/mermaid'

export type MermaidTheme = 'light' | 'dark'
export type MermaidDiagram = { svg: string; width: number; height: number }

export const MERMAID_SOURCE_MAX = 100_000
const DEFAULT_SIZE = { width: 640, height: 360 }
const MAX_CACHE = 32
const VIEWBOX_ATTR_RE = /\bviewBox\s*=\s*["']([^"']+)["']/i
const WIDTH_RE = /<svg\b[^>]*\bwidth\s*=\s*["'](\d+(?:\.\d+)?)(?:px)?["']/i
const HEIGHT_RE = /<svg\b[^>]*\bheight\s*=\s*["'](\d+(?:\.\d+)?)(?:px)?["']/i

const cache = new Map<string, MermaidDiagram>()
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

export function acceptsMermaidSource(source: string): boolean {
  const trimmed = source.trim()

  return trimmed.length > 0 && source.length <= MERMAID_SOURCE_MAX
}

function storeCache(key: string, diagram: MermaidDiagram) {
  if (cache.size >= MAX_CACHE) {
    const oldest = cache.keys().next().value

    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, diagram)
}

export function getCachedMermaidDiagram(
  source: string,
  theme: MermaidTheme,
): MermaidDiagram | undefined {
  return cache.get(`${theme}\0${source}`)
}

export function renderMermaidDiagram(source: string, theme: MermaidTheme): Promise<MermaidDiagram> {
  if (!acceptsMermaidSource(source)) return Promise.reject(new Error('Invalid Mermaid source'))
  const key = `${theme}\0${source}`
  const cached = cache.get(key)

  if (cached) return Promise.resolve(cached)

  const job = renderQueue
    .catch(() => null)
    .then(async () => {
      const hit = cache.get(key)

      if (hit) return hit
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
      } finally {
        if (typeof document !== 'undefined') document.getElementById(`d${id}`)?.remove()
      }
    })

  renderQueue = job

  return job
}
