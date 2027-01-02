import { createHash } from 'node:crypto'

/** A panel as the converted page lists it: its runner's item id and its title. */
export type BoardPageCard = { id: string; title: string }

// The page of a Board converted from a Dashboard: failures first, then the numbers,
// then charts and tables with their detail folded. It runs in the Board sandbox, so
// it is self-contained. Its colours are those of packages/design-tokens.
const PAGE = String.raw`<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{color-scheme:light;--bg:#fcfbf9;--fg:#1c1a17;--muted:#5c5852;--line:#e2dfda;--bad:#b91c1c;--mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace}
[data-theme=dark]{color-scheme:dark;--bg:#1a1917;--fg:#f2f0ec;--muted:#b8b4ad;--line:#33312e;--bad:#ef6252}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/20px system-ui,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
#root{max-width:1024px;min-height:100vh;margin:0 auto;border:solid var(--line);border-width:0 1px}
section{border-bottom:1px solid var(--line)}
.head{display:flex;flex-wrap:wrap;gap:2px 16px;align-items:baseline;justify-content:space-between;padding:14px 16px}
h2{margin:0;font-size:18px;line-height:24px;font-weight:500}
.mono{font:12px/20px var(--mono);color:var(--muted)}
.muted{color:var(--muted)}
.body{padding:0 16px 16px}
.bad{color:var(--bad)}
.bad::before{content:"";display:inline-block;width:8px;height:8px;margin-right:8px;background:currentColor}
.fail{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2fr);gap:2px 16px;padding:12px 16px;border-top:1px dashed var(--line)}
.fail pre{margin:0;max-height:120px;overflow:auto;font:12px/20px var(--mono);color:var(--muted);white-space:pre-wrap}
.band{display:flex;flex-wrap:wrap;overflow:hidden}
.cell{flex:1 1 168px;margin:0 -1px -1px 0;padding:16px;border:solid var(--line);border-width:0 1px 1px 0}
.big{margin:4px 0;font-size:clamp(26px,5vw,36px);line-height:44px;font-weight:500;letter-spacing:-.02em}
.gap{height:24px;border-bottom:1px solid var(--line);background:repeating-linear-gradient(315deg,var(--line) 0 1px,transparent 0 50%) 0 0/10px 10px}
.plot{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 12px}
.plot svg{display:block;width:100%;height:200px}
.axis{display:flex;justify-content:space-between;gap:16px}
.y{flex-direction:column;text-align:right}
.hit{fill:transparent}.hit:hover{fill:var(--fg);fill-opacity:.06}
.legend{display:flex;flex-wrap:wrap;gap:4px 16px;margin-top:8px}
.legend i{display:inline-block;width:8px;height:8px;margin-right:8px;background:var(--fg)}
.fold{display:flex;flex-direction:column}
.fold>details{order:1}
.fold>details:not([open])+.scroll tr:nth-child(n+10){display:none}
summary{padding-top:12px;color:var(--muted);cursor:pointer}
summary:hover{color:var(--fg)}
:focus-visible{outline:2px solid var(--fg);outline-offset:2px}
.scroll{max-height:480px;overflow:auto}
table{width:100%;border-collapse:collapse;font:inherit;color:inherit}
th,td{padding:10px 16px 10px 0;text-align:left;vertical-align:top;border-bottom:1px dashed var(--line)}
td{min-width:96px;max-width:420px}
th{position:sticky;top:0;background:var(--bg);font:12px/20px var(--mono);color:var(--muted);white-space:nowrap}
tr>:last-child{padding-right:0}
.num{min-width:64px;text-align:right;white-space:nowrap}
.bar{height:3px;margin-top:6px;background:var(--line)}
.bar i{display:block;height:100%;background:var(--fg)}
pre{margin:0;font:12px/20px var(--mono);white-space:pre-wrap}
@media(max-width:640px){.fail{grid-template-columns:minmax(0,1fr)}.plot svg{height:160px}}
</style>
<div id="root"><p class="head muted">Loading…</p></div>
<script>
const CARDS = __CARDS__
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => '&#' + c.charCodeAt(0) + ';')
const num = (v) => Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 })
const short = (v) => Number(v).toLocaleString(undefined, { notation: 'compact' })
const when = (v) => new Date(v).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const root = document.getElementById('root')
// Folds someone opened stay open when new data redraws the page.
const opened = new Set()
const fold = (id, label, inner) => '<details data-id="' + esc(id) + '"' + (opened.has(id) ? ' open' : '') + '><summary>' + label + '</summary>' + inner + '</details>'

function scalar(o) {
  const unit = o.unit ?? 'usd'
  const value = unit === 'usd'
    ? o.value.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
    : unit === 'percent' ? o.value.toLocaleString(undefined, { maximumFractionDigits: 1 }) + '%' : o.value.toLocaleString()
  const delta = typeof o.deltaPct === 'number' ? (o.deltaPct > 0 ? '▲ ' : o.deltaPct < 0 ? '▼ ' : '') + Math.abs(o.deltaPct).toFixed(1) + '%' : ''
  return '<div class="big">' + esc(value) + '</div><div class="muted">' + [delta, esc(o.sublabel)].filter(Boolean).join(' · ') + '</div>'
}

function rows(columns, data) {
  // A table ranked by its first number gets a bar under that number.
  const rank = columns.find((c) => c.numeric)?.key
  const ranked = data.length > 1 && data.every((r, i) => typeof r[rank] === 'number' && r[rank] >= 0 && (!i || r[rank] <= data[i - 1][rank]))
  const cls = (c) => (c.numeric ? ' class="num"' : '')
  const bar = (r, c) => (ranked && c.key === rank ? '<div class="bar"><i style="width:' + (r[rank] / (data[0][rank] || 1)) * 100 + '%"></i></div>' : '')
  return '<div class="scroll"><table><tr>' + columns.map((c) => '<th' + cls(c) + '>' + esc(c.label ?? c.key) + '</th>').join('') + '</tr>' +
    data.map((r) => '<tr>' + columns.map((c) => '<td' + cls(c) + '>' + esc((c.numeric && typeof r[c.key] === 'number' ? num(r[c.key]) : r[c.key]) ?? '—') + bar(r, c) + '</td>').join('') + '</tr>').join('') + '</table></div>'
}

function table(o, id) {
  if (!o.rows.length) return '<div class="muted">No rows.</div>'
  return '<div class="fold">' + (o.rows.length > 10 ? fold(id, 'All ' + o.rows.length + ' rows', '') : '') + rows(o.columns, o.rows) + '</div>'
}

function chart(o, id) {
  const W = 1000, H = 200, data = o.data, stacked = o.stacked && o.type !== 'line'
  let min = 0, max = 0
  for (const r of data) {
    const values = o.series.map((s) => r[s.key] ?? 0)
    const sum = (sign) => values.filter((v) => v * sign > 0).reduce((a, b) => a + b, 0)
    min = Math.min(min, ...(stacked ? [sum(-1)] : values))
    max = Math.max(max, ...(stacked ? [sum(1)] : values))
  }
  const slot = W / data.length
  const y = (v) => 2 + (H - 4) * (1 - (v - min) / (max - min || 1))
  // One ink for every series, from full strength to faint.
  const ink = (j) => (1 - (j / o.series.length) * 0.85).toFixed(2)
  const up = data.map(() => 0), down = data.map(() => 0)
  let marks = ''
  o.series.forEach((s, j) => {
    // Each run is unbroken: a null value leaves a gap.
    const runs = [[]]
    data.forEach((r, i) => {
      const v = r[s.key]
      if (v === null || v === undefined) return runs.push([])
      const stack = v >= 0 ? up : down
      const from = stacked ? stack[i] : 0
      if (stacked) stack[i] += v
      if (o.type !== 'bar') return runs[runs.length - 1].push({ x: slot * (i + 0.5), y: y(from + v), base: y(from) })
      const width = (slot * 0.8) / (stacked ? 1 : o.series.length)
      marks += '<rect x="' + (slot * (i + 0.1) + (stacked ? 0 : width * j)) + '" y="' + Math.min(y(from), y(from + v)) + '" width="' + width + '" height="' + Math.abs(y(from) - y(from + v)) + '" fill="var(--fg)" fill-opacity="' + ink(j) + '"/>'
    })
    for (const run of runs.filter((r) => r.length)) {
      // A point on its own is drawn as a short dash.
      const points = run.length > 1 ? run : [-0.2, 0.2].map((d) => ({ ...run[0], x: run[0].x + slot * d }))
      const line = points.map((p) => p.x + ',' + p.y).join(' ')
      if (o.type === 'area') marks += '<polygon points="' + line + ' ' + points.slice().reverse().map((p) => p.x + ',' + p.base).join(' ') + '" fill="var(--fg)" fill-opacity="' + ink(j) * 0.2 + '"/>'
      marks += '<polyline points="' + line + '" fill="none" stroke="var(--fg)" stroke-opacity="' + ink(j) + '" stroke-width="1.5" vector-effect="non-scaling-stroke"/>'
    }
  })
  const rule = (v) => '<line x2="' + W + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="var(--line)" vector-effect="non-scaling-stroke"/>'
  const hits = data.map((r, i) => '<rect class="hit" x="' + slot * i + '" width="' + slot + '" height="' + H + '"><title>' + esc([r[o.xKey]].concat(o.series.map((s) => (s.label ?? s.key) + ': ' + (r[s.key] == null ? '—' : num(r[s.key])))).join('\n')) + '</title></rect>').join('')
  const ends = [data[0], data[data.length - 1]].slice(0, data.length)
  const columns = [{ key: o.xKey }].concat(o.series.map((s) => ({ ...s, numeric: true })))
  return (o.description ? '<p class="muted" style="margin:0 0 12px">' + esc(o.description) + '</p>' : '') +
    '<div class="plot"><div class="axis y mono"><span>' + short(max) + '</span><span>' + short(min) + '</span></div>' +
    '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' + rule(max) + rule(min < 0 ? 0 : max / 2) + rule(min) + marks + hits + '</svg>' +
    '<span></span><div class="axis mono">' + ends.map((r) => '<span>' + esc(r[o.xKey]) + '</span>').join('') + '</div></div>' +
    (o.series.length > 1 ? '<div class="legend">' + o.series.map((s, j) => '<span><i style="opacity:' + ink(j) + '"></i>' + esc(s.label ?? s.key) + '</span>').join('') + '</div>' : '') +
    fold(id, 'Data', rows(columns, data))
}

function body({ id, data }) {
  const o = data.output
  if (o === undefined) return '<div class="muted">No data yet.</div>'
  try {
    if (o.kind === 'scalar') return scalar(o)
    if (o.kind === 'table') return table(o, id)
    if (o.kind === 'chart') return o.data.length ? chart(o, id) : '<div class="muted">No data.</div>'
  } catch (e) {}
  return '<pre class="scroll">' + esc(JSON.stringify(o, null, 2)) + '</pre>'
}

// What needs someone first, then the numbers, then charts and tables with their detail folded.
function render(items) {
  const byId = new Map(items.map((i) => [i.id, i.data]))
  const listed = new Set(CARDS.map((c) => c.id))
  // Runners added after the conversion show after the converted panels.
  const added = items.filter((i) => !listed.has(i.id) && 'ranAt' in i.data).map((i) => ({ id: i.id, title: i.data.output?.title }))
  const panels = CARDS.concat(added).filter((c) => byId.has(c.id)).map((c) => ({ ...c, data: byId.get(c.id) }))
  const failed = panels.filter((p) => p.data.error)
  const isNumber = (p) => p.data.output?.kind === 'scalar'
  const name = (p) => '<span' + (p.data.error ? ' class="bad"' : '') + '>' + esc(p.title) + '</span>'
  const stamp = (p) => (p.data.ranAt ? '<div class="mono">' + esc(when(p.data.ranAt)) + '</div>' : '')
  const parts = [
    failed.length && '<section><div class="head"><h2>Needs attention</h2><span class="mono">' + failed.length + ' of ' + panels.length + ' not updated</span></div>' + failed.map((p) =>
      '<div class="fail"><div class="bad">' + esc(p.title) + '</div><pre>' + esc(p.data.error.kind) + ': ' + esc(p.data.error.message) + '</pre></div>').join('') + '</section>',
    panels.some(isNumber) && '<section class="band">' + panels.filter(isNumber).map((p) => '<div class="cell">' + name(p) + body(p) + stamp(p) + '</div>').join('') + '</section>',
    ...panels.filter((p) => !isNumber(p)).map((p) => '<section><div class="head"><h2>' + name(p) + '</h2>' + stamp(p) + '</div><div class="body">' + body(p) + '</div></section>'),
  ]
  root.innerHTML = parts.filter(Boolean).join('<div class="gap"></div>') || '<p class="head muted">This Board has no panels.</p>'
}
root.addEventListener('toggle', (e) => opened[e.target.open ? 'add' : 'delete'](e.target.dataset.id), true)
window.nuphos.board.items.list().then(render)
window.nuphos.board.onChange(render)
</script>
`

function cardsLine(cards: BoardPageCard[]): string {
  // `<` is escaped so a title cannot close the script element.
  const json = JSON.stringify(cards).replaceAll('<', String.raw`\u003c`)

  return `const CARDS = ${json}`
}

export function boardPageHtml(cards: BoardPageCard[]): string {
  return PAGE.replace('const CARDS = __CARDS__', () => cardsLine(cards))
}

// SHA-256 of the page conversions wrote until this one replaced it.
const RETIRED_PAGE = '8f297f6029438a91bc217dba9fb08a8792a65732400282464bca410caa89970b'

/**
 * The current page for `html` when that is, byte for byte, the retired page listing
 * panels with these titles. Null for any other page, so one somebody edited stays theirs.
 */
export async function replaceRetiredPage(
  html: string,
  panelTitles: () => Promise<string[]>,
): Promise<string | null> {
  const line = /^const CARDS = .*$/mu.exec(html)?.[0]

  if (!line) return null
  const template = html.replace(line, () => 'const CARDS = __CARDS__')

  if (createHash('sha256').update(template).digest('hex') !== RETIRED_PAGE) return null
  const ids = [...line.matchAll(/(?<="id":")[0-9a-f]{24}(?=")/gu)].map(String)
  const titles = await panelTitles()
  const cards = ids.map((id, index) => ({ id, title: titles[index] ?? '' }))

  return ids.length === titles.length && cardsLine(cards) === line ? boardPageHtml(cards) : null
}
