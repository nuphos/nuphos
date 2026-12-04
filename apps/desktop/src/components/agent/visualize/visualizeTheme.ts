import type { VisualizeTheme } from './visualizeSandbox'

// The app's colors, resolved through its Tailwind tokens: each probe carries
// one class and gives back the color it computes to, whatever chain of CSS
// variables the theme (or a palette override) defines it with.
const PROBES: [name: string, className: string, property: 'color' | 'backgroundColor'][] = [
  ['--nuphos-text', 'text-main', 'color'],
  ['--nuphos-text-secondary', 'text-secondary', 'color'],
  ['--nuphos-text-tertiary', 'text-tertiary', 'color'],
  ['--nuphos-surface', 'bg-surface-sheet', 'backgroundColor'],
  ['--nuphos-subtle', 'bg-state-selected', 'backgroundColor'],
  ['--nuphos-accent', 'bg-action-primary', 'backgroundColor'],
  ['--nuphos-accent-text', 'text-inverse', 'color'],
  ['--nuphos-success', 'text-success', 'color'],
  ['--nuphos-error', 'text-error', 'color'],
]

// Six series colors per theme, distinct in hue and lightness for charts.
const SERIES = {
  light: ['#2563eb', '#ea580c', '#059669', '#9333ea', '#dc2626', '#0891b2'],
  dark: ['#60a5fa', '#fb923c', '#34d399', '#c084fc', '#f87171', '#22d3ee'],
}

const FONT = "-apple-system, BlinkMacSystemFont, Inter, system-ui, 'PingFang TC', sans-serif"
const MONO = "ui-monospace, 'SF Mono', Menlo, Consolas, monospace"

export function readVisualizeTheme(theme: 'light' | 'dark'): VisualizeTheme {
  const vars: Record<string, string> = {
    '--nuphos-font': FONT,
    '--nuphos-mono': MONO,
    '--nuphos-radius': '10px',
  }

  SERIES[theme].forEach((color, i) => {
    vars[`--nuphos-series-${String(i + 1)}`] = color
  })
  if (typeof document === 'undefined') return { theme, vars }
  const host = document.createElement('div')

  host.setAttribute('aria-hidden', 'true')
  host.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;visibility:hidden'
  for (const [, className] of PROBES) {
    const probe = document.createElement('span')

    probe.className = className
    host.appendChild(probe)
  }
  document.body.appendChild(host)
  PROBES.forEach(([name, , property], i) => {
    const value = getComputedStyle(host.children[i])[property]

    if (value && value !== 'rgba(0, 0, 0, 0)') vars[name] = value
  })
  const line = document.createElement('span')

  line.className = 'border border-line-control'
  host.appendChild(line)
  vars['--nuphos-border'] = getComputedStyle(line).borderTopColor
  vars['--nuphos-bg'] = getComputedStyle(document.body).backgroundColor
  host.remove()

  return { theme, vars }
}
