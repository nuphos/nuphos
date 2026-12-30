/** A panel as the converted page lists it: its runner's item id and its title. */
export type BoardPageCard = { id: string; title: string }

// The page of a Board converted from a Dashboard. It draws each panel's last
// output the way the Dashboard did (scalar, table, area/bar/line chart) and runs
// in the Board sandbox, so it is self-contained.
const PAGE = `<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{margin:16px;font:13px system-ui,sans-serif;color:#1f2328;background:#fff;--s0:#2f4f7f;--s1:#2f4f7f99;--s2:#2f4f7f59;--s3:#5c5852;--s4:#69645d}
[data-theme=dark] body{color:#e6e6e6;background:#141414;--s0:#7c9ccb;--s1:#7c9ccb99;--s2:#7c9ccb59;--s3:#b8b4ad;--s4:#a09c95}
#root{columns:2 420px;column-gap:12px}
.card{break-inside:avoid;margin:0 0 12px;padding:12px;border:1px solid #8884;border-radius:12px}
h2{margin:0 0 8px;font-size:13px}
.big{font-size:30px;font-weight:600;font-variant-numeric:tabular-nums}
.muted{opacity:.6;font-size:12px}.err{color:#d1453b;font-size:12px;white-space:pre-wrap}
.scroll{max-height:320px;overflow:auto}
table{border-collapse:collapse;width:100%}th,td{padding:4px 8px;text-align:left;white-space:nowrap;border-bottom:1px solid #8883}
th{position:sticky;top:0;background:#fff}[data-theme=dark] th{background:#141414}
.num{text-align:right;font-variant-numeric:tabular-nums}
svg{display:block;width:100%;height:auto}svg text{fill:currentColor;opacity:.6;font-size:11px}
.key{display:inline-block;width:8px;height:8px;margin:0 4px 0 10px;border-radius:2px}
.legend{font-size:12px}
</style>
<div id="root">Loading…</div>
<script>
const CARDS = __CARDS__
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => '&#' + c.charCodeAt(0) + ';')
const num = (v) => Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 })

function scalar(o) {
  const unit = o.unit ?? 'usd'
  const value = unit === 'usd'
    ? o.value.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
    : unit === 'percent' ? o.value.toLocaleString(undefined, { maximumFractionDigits: 1 }) + '%' : o.value.toLocaleString()
  const delta = typeof o.deltaPct === 'number'
    ? '<div class="muted">' + (o.deltaPct > 0 ? '▲' : o.deltaPct < 0 ? '▼' : '') + ' ' + Math.abs(o.deltaPct).toFixed(1) + '%</div>' : ''
  return '<div class="big">' + esc(value) + '</div>' + delta + (o.sublabel ? '<div class="muted">' + esc(o.sublabel) + '</div>' : '')
}

function table(o) {
  if (!o.rows.length) return '<div class="muted">No rows.</div>'
  const cls = (c) => (c.numeric ? ' class="num"' : '')
  return '<div class="scroll"><table><tr>' + o.columns.map((c) => '<th' + cls(c) + '>' + esc(c.label ?? c.key) + '</th>').join('') + '</tr>' +
    o.rows.map((r) => '<tr>' + o.columns.map((c) => '<td' + cls(c) + '>' + esc(r[c.key] ?? '—') + '</td>').join('') + '</tr>').join('') + '</table></div>'
}

function chart(o) {
  const W = 600, H = 220, L = 56, B = 20, T = 8
  const rows = o.data, stacked = o.stacked && o.type !== 'line'
  let min = 0, max = 0
  for (const r of rows) {
    let up = 0, down = 0
    for (const s of o.series) {
      const v = r[s.key] ?? 0
      if (v >= 0) up += v
      else down += v
      if (!stacked) { min = Math.min(min, v); max = Math.max(max, v) }
    }
    if (stacked) { min = Math.min(min, down); max = Math.max(max, up) }
  }
  const span = max - min || 1
  const slot = (W - L) / rows.length
  const x = (i) => L + slot * (i + 0.5)
  const y = (v) => T + (H - T - B) * (1 - (v - min) / span)
  const up = rows.map(() => 0), down = rows.map(() => 0)
  let marks = ''
  o.series.forEach((s, j) => {
    // The Dashboard's series colours: one data hue fading, then the text tones.
    const color = 'var(--s' + (j % 5) + ')'
    const points = []
    rows.forEach((r, i) => {
      const v = r[s.key]
      if (v === null || v === undefined) return points.push(null)
      const stack = v >= 0 ? up : down
      const from = stacked ? stack[i] : 0
      if (stacked) stack[i] += v
      const tip = '<title>' + esc(r[o.xKey]) + ' · ' + esc(s.label ?? s.key) + ': ' + esc(num(v)) + '</title>'
      if (o.type === 'bar') {
        const width = (slot * 0.8) / (stacked ? 1 : o.series.length)
        const left = L + slot * i + slot * 0.1 + (stacked ? 0 : width * j)
        marks += '<rect x="' + left + '" y="' + Math.min(y(from), y(from + v)) + '" width="' + width + '" height="' + Math.abs(y(from) - y(from + v)) + '" style="fill:' + color + '">' + tip + '</rect>'
      } else {
        points.push({ x: x(i), y: y(from + v), base: y(from) })
        marks += '<circle cx="' + x(i) + '" cy="' + y(from + v) + '" r="' + (rows.length > 60 ? 1 : 2.5) + '" style="fill:' + color + '">' + tip + '</circle>'
      }
    })
    if (o.type === 'bar') return
    // A null value leaves a gap.
    const runs = [[]]
    for (const p of points) p ? runs[runs.length - 1].push(p) : runs.push([])
    for (const run of runs.filter((r) => r.length > 1)) {
      const line = run.map((p) => p.x + ',' + p.y).join(' ')
      if (o.type === 'area') marks += '<polygon points="' + line + ' ' + run.slice().reverse().map((p) => p.x + ',' + p.base).join(' ') + '" style="fill:' + color + '" opacity=".25"/>'
      marks += '<polyline points="' + line + '" fill="none" style="stroke:' + color + '" stroke-width="1.5"/>'
    }
  })
  const label = (v) => Number(v).toLocaleString(undefined, { notation: 'compact' })
  const axis = [max, min].map((v) => '<text x="' + (L - 6) + '" y="' + (y(v) + 4) + '" text-anchor="end">' + esc(label(v)) + '</text>').join('') +
    '<line x1="' + L + '" x2="' + W + '" y1="' + y(0) + '" y2="' + y(0) + '" stroke="currentColor" opacity=".2"/>' +
    '<text x="' + L + '" y="' + (H - 4) + '">' + esc(rows[0][o.xKey]) + '</text>' +
    (rows.length > 1 ? '<text x="' + W + '" y="' + (H - 4) + '" text-anchor="end">' + esc(rows[rows.length - 1][o.xKey]) + '</text>' : '')
  const legend = o.series.map((s, j) => '<span class="key" style="background:var(--s' + (j % 5) + ')"></span><span class="muted">' + esc(s.label ?? s.key) + '</span>').join('')
  return (o.description ? '<div class="muted">' + esc(o.description) + '</div>' : '') +
    '<svg viewBox="0 0 ' + W + ' ' + H + '">' + axis + marks + '</svg><div class="legend">' + legend + '</div>'
}

function body(data) {
  const o = data.output
  if (o === undefined) return data.error ? '' : '<div class="muted">No data yet.</div>'
  try {
    if (o.kind === 'scalar') return scalar(o)
    if (o.kind === 'table') return table(o)
    if (o.kind === 'chart' && o.data.length) return chart(o)
  } catch (e) {}
  return '<pre class="scroll">' + esc(JSON.stringify(o, null, 2)) + '</pre>'
}

function render(items) {
  const byId = new Map(items.map((i) => [i.id, i.data]))
  const listed = new Set(CARDS.map((c) => c.id))
  // Runners added after the conversion show after the converted panels.
  const added = items.filter((i) => !listed.has(i.id) && 'ranAt' in i.data).map((i) => ({ id: i.id, title: i.data.output?.title }))
  document.getElementById('root').innerHTML = CARDS.concat(added).filter((c) => byId.has(c.id)).map((c) => {
    const data = byId.get(c.id)
    return '<div class="card"><h2>' + esc(c.title) + '</h2>' + body(data) +
      (data.error ? '<div class="err">' + esc(data.error.kind) + ': ' + esc(data.error.message) + '</div>' : '') +
      (data.ranAt ? '<div class="muted">Updated ' + esc(new Date(data.ranAt).toLocaleString()) + '</div>' : '') + '</div>'
  }).join('') || 'This Board has no panels.'
}
window.nuphos.board.items.list().then(render)
window.nuphos.board.onChange(render)
</script>
`

export function boardPageHtml(cards: BoardPageCard[]): string {
  // \`<\` is escaped so a title cannot close the script element.
  const json = JSON.stringify(cards).replaceAll('<', '\\u003c')

  return PAGE.replace('__CARDS__', () => json)
}
