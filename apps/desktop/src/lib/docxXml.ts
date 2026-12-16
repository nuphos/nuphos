import { DocxError } from './docxArchive.ts'
import {
  childElements,
  firstChild,
  parseHeadingMap,
  parseNumberingMap,
  parseRels,
  parseXml,
  rAttr,
  toggleOn,
  wAttr,
} from './docxXmlMeta.ts'

import type { DocxArchiveParts } from './docxArchive.ts'
import type { DocxRels, HeadingLevel } from './docxXmlMeta.ts'

export type DocxRun =
  | {
      text: string
      bold?: boolean
      italic?: boolean
      underline?: boolean
      strike?: boolean
      code?: boolean
      href?: string
    }
  | { br: true }

export type DocxTableCell = {
  runs: DocxRun[]
  header?: boolean
  colSpan?: number
}

export type DocxBlock =
  | { type: 'heading'; level: HeadingLevel; runs: DocxRun[] }
  | { type: 'paragraph'; runs: DocxRun[] }
  | { type: 'list'; ordered: boolean; items: { level: number; runs: DocxRun[] }[] }
  | { type: 'table'; rows: { cells: DocxTableCell[] }[] }
  | { type: 'image'; mime: string; data: Uint8Array; alt: string }

const MAX_BLOCKS = 4000
const MAX_TABLE_ROWS = 500
const MAX_TABLE_COLS = 40
const MAX_TEXT_CHARS = 500_000
const MONO_FONT = /(?:mono|consolas|courier|menlo|fira code|jetbrains)/i

type ParseState = {
  chars: number
  rels: DocxRels
  headings: Map<string, HeadingLevel>
  numbering: Map<string, boolean>
}

function addChars(state: ParseState, count: number) {
  state.chars += count
  if (state.chars > MAX_TEXT_CHARS) throw new DocxError('invalid', 'DOCX text limit')
}

function parseRunElement(runEl: Element, state: ParseState, href?: string) {
  const runs: DocxRun[] = []
  const images: { mime: string; data: Uint8Array; alt: string }[] = []
  const rPr = firstChild(runEl, 'rPr')
  const bold = toggleOn(rPr ? firstChild(rPr, 'b') : undefined)
  const italic = toggleOn(rPr ? firstChild(rPr, 'i') : undefined)
  const uEl = rPr ? firstChild(rPr, 'u') : undefined
  const underline = Boolean(uEl && (wAttr(uEl, 'val') ?? 'single') !== 'none')
  const strike = toggleOn(
    rPr ? (firstChild(rPr, 'strike') ?? firstChild(rPr, 'dstrike')) : undefined,
  )
  const rFonts = rPr ? firstChild(rPr, 'rFonts') : undefined
  const fontName = rFonts ? (wAttr(rFonts, 'ascii') ?? wAttr(rFonts, 'hAnsi') ?? '') : ''
  const rStyle = rPr ? firstChild(rPr, 'rStyle') : undefined
  const code = MONO_FONT.test(fontName) || /code/i.test(wAttr(rStyle ?? runEl, 'val') ?? '')

  for (const child of childElements(runEl)) {
    if (child.localName === 't' || child.localName === 'delText') {
      const text = child.textContent ?? ''

      if (!text) continue
      addChars(state, text.length)
      runs.push({
        text,
        ...(bold ? { bold } : {}),
        ...(italic ? { italic } : {}),
        ...(underline ? { underline } : {}),
        ...(strike ? { strike } : {}),
        ...(code ? { code } : {}),
        ...(href ? { href } : {}),
      })
    } else if (child.localName === 'tab') {
      addChars(state, 4)
      runs.push({ text: '    ', ...(href ? { href } : {}) })
    } else if (child.localName === 'br' || child.localName === 'cr') {
      runs.push({ br: true })
    } else if (child.localName === 'drawing') {
      const blips = Array.from(child.getElementsByTagName('*')).filter(
        (node) => node.localName === 'blip',
      )
      const docPr = Array.from(child.getElementsByTagName('*')).find(
        (node) => node.localName === 'docPr',
      )
      const alt = docPr?.getAttribute('descr') || docPr?.getAttribute('name') || 'Image'

      for (const blip of blips) {
        const embedId = rAttr(blip, 'embed')
        const part = embedId ? state.rels.images.get(embedId) : undefined

        if (part) images.push({ mime: part.mime, data: part.data, alt })
      }
    }
  }

  return { runs, images }
}

function parseParagraphContent(pEl: Element, state: ParseState) {
  const runs: DocxRun[] = []
  const images: { mime: string; data: Uint8Array; alt: string }[] = []

  for (const child of childElements(pEl)) {
    if (child.localName === 'r') {
      const parsed = parseRunElement(child, state)

      runs.push(...parsed.runs)
      images.push(...parsed.images)
    } else if (child.localName === 'hyperlink') {
      const relId = rAttr(child, 'id')
      const href = relId ? state.rels.links.get(relId) : undefined

      for (const runEl of childElements(child, 'r')) {
        const parsed = parseRunElement(runEl, state, href)

        runs.push(...parsed.runs)
        images.push(...parsed.images)
      }
    }
  }

  return { runs, images }
}

function hasVisibleRuns(runs: readonly DocxRun[]): boolean {
  return runs.some((run) => !('br' in run) && run.text.trim().length > 0)
}

function parseTable(tblEl: Element, state: ParseState): DocxBlock | null {
  const rows: { cells: DocxTableCell[] }[] = []
  const trList = childElements(tblEl, 'tr')

  if (trList.length > MAX_TABLE_ROWS) throw new DocxError('invalid', 'DOCX table row limit')
  for (const tr of trList) {
    const trPr = firstChild(tr, 'trPr')
    const isHeader = Boolean(trPr && firstChild(trPr, 'tblHeader'))
    const tcList = childElements(tr, 'tc')

    if (tcList.length > MAX_TABLE_COLS) throw new DocxError('invalid', 'DOCX table column limit')
    const cells: DocxTableCell[] = []

    for (const tc of tcList) {
      const tcPr = firstChild(tc, 'tcPr')
      const gridSpan = tcPr ? firstChild(tcPr, 'gridSpan') : undefined
      const span = gridSpan ? Number(wAttr(gridSpan, 'val')) : 1
      const runs: DocxRun[] = []

      childElements(tc, 'p').forEach((p, idx) => {
        if (idx > 0 && runs.length > 0) runs.push({ br: true })
        runs.push(...parseParagraphContent(p, state).runs)
      })
      cells.push({
        runs,
        ...(isHeader ? { header: true } : {}),
        ...(Number.isInteger(span) && span > 1 && span <= MAX_TABLE_COLS ? { colSpan: span } : {}),
      })
    }
    if (cells.length) rows.push({ cells })
  }
  const hasAny = rows.some((row) => row.cells.some((cell) => hasVisibleRuns(cell.runs)))

  return hasAny ? { type: 'table', rows } : null
}

/** Parse unpacked OOXML parts into a safe, read-only document AST. */
export function parseDocxParts(parts: DocxArchiveParts): DocxBlock[] {
  const documentXml = parts.xml['word/document.xml']

  if (!documentXml) throw new DocxError('invalid', 'Missing word/document.xml')
  const doc = parseXml(documentXml)
  const body = Array.from(doc.getElementsByTagName('*')).find((node) => node.localName === 'body')

  if (!body) throw new DocxError('invalid', 'Missing document body')
  const state: ParseState = {
    chars: 0,
    rels: parseRels(parts.xml['word/_rels/document.xml.rels'], parts.media),
    headings: parseHeadingMap(parts.xml['word/styles.xml']),
    numbering: parseNumberingMap(parts.xml['word/numbering.xml']),
  }
  const blocks: DocxBlock[] = []
  let activeList: {
    ordered: boolean
    numId: string
    items: { level: number; runs: DocxRun[] }[]
  } | null = null

  const flushList = () => {
    if (!activeList) return
    if (activeList.items.length)
      blocks.push({ type: 'list', ordered: activeList.ordered, items: activeList.items })
    activeList = null
  }
  const pushBlock = (block: DocxBlock) => {
    if (blocks.length >= MAX_BLOCKS) throw new DocxError('invalid', 'DOCX block limit')
    blocks.push(block)
  }

  for (const child of childElements(body)) {
    if (child.localName === 'p') {
      const pPr = firstChild(child, 'pPr')
      const pStyle = pPr ? firstChild(pPr, 'pStyle') : undefined
      const styleId = pStyle ? (wAttr(pStyle, 'val') ?? '') : ''
      const numPr = pPr ? firstChild(pPr, 'numPr') : undefined
      const { runs, images } = parseParagraphContent(child, state)

      if (numPr && hasVisibleRuns(runs)) {
        const numId = wAttr(firstChild(numPr, 'numId') ?? numPr, 'val') ?? '0'
        const ilvl = Number(wAttr(firstChild(numPr, 'ilvl') ?? numPr, 'val') ?? '0')
        const level = Number.isInteger(ilvl) && ilvl >= 0 ? Math.min(ilvl, 4) : 0
        const ordered = state.numbering.get(numId) ?? false

        if (!activeList || activeList.numId !== numId) {
          flushList()
          activeList = { ordered, numId, items: [] }
        }
        activeList.items.push({ level, runs })
      } else {
        flushList()
        if (hasVisibleRuns(runs)) {
          const fallbackMatch = /^Heading([1-6])$/i.exec(styleId)
          const headingLevel =
            state.headings.get(styleId) ??
            (fallbackMatch ? (Number(fallbackMatch[1]) as HeadingLevel) : undefined)

          if (headingLevel) pushBlock({ type: 'heading', level: headingLevel, runs })
          else pushBlock({ type: 'paragraph', runs })
        }
      }
      for (const img of images) {
        flushList()
        pushBlock({ type: 'image', ...img })
      }
    } else if (child.localName === 'tbl') {
      flushList()
      const table = parseTable(child, state)

      if (table) pushBlock(table)
    }
  }
  flushList()

  return blocks
}
