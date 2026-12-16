import { Check, Copy, Maximize2 } from 'lucide-react'
import { useContext, useEffect, useRef, useState } from 'react'
import { CodeBlock, CodeBlockCopyButton } from 'streamdown'

import { ThemeContext } from '../../../hooks/useTheme'
import { t } from '../../../i18n'

import { MermaidLightbox } from './MermaidLightbox'
import {
  acceptsMermaidSource,
  getCachedMermaidDiagram,
  renderMermaidDiagram,
} from './mermaidRender'

import type { MermaidDiagram, MermaidTheme } from './mermaidRender'
import type { CustomRendererProps } from 'streamdown'

function readDocumentTheme(): MermaidTheme {
  if (typeof document === 'undefined') return 'dark'

  return document.documentElement.classList.contains('light') ? 'light' : 'dark'
}

function useMermaidTheme(): MermaidTheme {
  const ctx = useContext(ThemeContext)
  const [fallbackTheme, setFallbackTheme] = useState<MermaidTheme>(readDocumentTheme)

  useEffect(() => {
    if (ctx || typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(() => setFallbackTheme(readDocumentTheme()))

    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })

    return () => observer.disconnect()
  }, [ctx])

  return ctx ? ctx.resolved : fallbackTheme
}

const HEADER_BUTTON =
  'inline-flex h-5 w-5 items-center justify-center rounded text-tertiary transition-colors hover:bg-state-hover hover:text-main focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-focus'

export function MermaidBlock({ code, isIncomplete }: CustomRendererProps) {
  const theme = useMermaidTheme()
  const renderable = !isIncomplete && acceptsMermaidSource(code)
  const currentKey = `${theme}\0${code}`
  const cached = renderable ? getCachedMermaidDiagram(code, theme) : undefined
  const [rendered, setRendered] = useState<{ key: string; diagram: MermaidDiagram } | null>(null)
  const [fullscreen, setFullscreen] = useState(false)
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<number | undefined>(undefined)

  const latest = rendered?.key === currentKey ? rendered.diagram : null
  const diagram = renderable ? (cached ?? latest) : null

  useEffect(() => () => window.clearTimeout(copyTimer.current), [])

  useEffect(() => {
    if (!renderable || cached) return
    let active = true

    renderMermaidDiagram(code, theme)
      .then((next) => {
        if (active) setRendered({ key: currentKey, diagram: next })
      })
      .catch(() => {
        if (active) setRendered(null)
      })

    return () => {
      active = false
    }
  }, [code, theme, renderable, cached, currentKey])

  if (!diagram) {
    return (
      <CodeBlock code={code} language="mermaid" isIncomplete={isIncomplete} lineNumbers={false}>
        <CodeBlockCopyButton />
      </CodeBlock>
    )
  }

  const handleCopy = () => {
    navigator.clipboard
      .writeText(code)
      .then(() => {
        setCopied(true)
        window.clearTimeout(copyTimer.current)
        copyTimer.current = window.setTimeout(() => setCopied(false), 1500)
      })
      .catch(() => null)
  }

  return (
    <>
      <div
        className="my-2 overflow-hidden rounded-md bg-surface-sunken/50 ring-1 ring-line-control/50"
        data-testid="mermaid-block"
      >
        <div className="flex h-7 items-center justify-between border-b border-line-control/40 px-2.5">
          <span className="font-mono text-[11px] uppercase tracking-wider text-tertiary">
            mermaid
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              className={HEADER_BUTTON}
              aria-label={t('Copy source')}
              title={t('Copy source')}
              onClick={handleCopy}
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-success" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              type="button"
              className={HEADER_BUTTON}
              aria-label={t('View fullscreen')}
              title={t('View fullscreen')}
              onClick={() => setFullscreen(true)}
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        <button
          type="button"
          className="block w-full cursor-zoom-in overflow-hidden px-4 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-line-focus"
          aria-label={t('View fullscreen')}
          data-testid="mermaid-preview-button"
          onClick={() => setFullscreen(true)}
        >
          <div
            className="flex w-full items-center justify-center [&_svg]:h-auto [&_svg]:max-h-[388px] [&_svg]:max-w-full [&_svg]:w-auto"
            dangerouslySetInnerHTML={{ __html: diagram.svg }}
          />
        </button>
      </div>
      <MermaidLightbox
        open={fullscreen}
        diagram={diagram}
        source={code}
        theme={theme}
        onClose={() => setFullscreen(false)}
      />
    </>
  )
}
