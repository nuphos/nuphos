import { DocxError } from './docxArchive.ts'

import type { DocxMediaPart } from './docxArchive.ts'

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6

const SAFE_HREF = /^(?:https?:|mailto:)/i

export function parseXml(source: string): Document {
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new DocxError('invalid', 'Disallowed XML entity')
  const doc = new DOMParser().parseFromString(source, 'application/xml')

  if (doc.getElementsByTagName('parsererror').length)
    throw new DocxError('invalid', 'Malformed DOCX XML')

  return doc
}

export function childElements(parent: Element, localName?: string): Element[] {
  const out: Element[] = []

  for (const node of Array.from(parent.childNodes)) {
    if (node.nodeType === 1) {
      const el = node as Element

      if (!localName || el.localName === localName) out.push(el)
    }
  }

  return out
}

export function firstChild(parent: Element, localName: string): Element | undefined {
  return childElements(parent, localName)[0]
}

export function wAttr(el: Element, name: string): string | null {
  return (
    el.getAttribute(`w:${name}`) ??
    el.getAttributeNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', name) ??
    el.getAttribute(name)
  )
}

export function rAttr(el: Element, name: string): string | null {
  return (
    el.getAttribute(`r:${name}`) ??
    el.getAttributeNS(
      'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
      name,
    ) ??
    el.getAttribute(name)
  )
}

export function toggleOn(el: Element | undefined): boolean {
  if (!el) return false
  const val = wAttr(el, 'val')

  return val === null || (val !== '0' && val.toLowerCase() !== 'false' && val !== 'none')
}

export function parseHeadingMap(stylesXml: string | undefined): Map<string, HeadingLevel> {
  const map = new Map<string, HeadingLevel>()

  if (!stylesXml) return map
  const doc = parseXml(stylesXml)

  for (const style of Array.from(doc.getElementsByTagName('*'))) {
    if (style.localName !== 'style') continue
    const id = wAttr(style, 'styleId')

    if (!id) continue
    const nameEl = firstChild(style, 'name')
    const name = wAttr(nameEl ?? style, 'val') ?? id
    const headingMatch = /^(?:heading|標題)\s*([1-6])$/i.exec(name) ?? /^Heading([1-6])$/i.exec(id)

    if (headingMatch) {
      map.set(id, Number(headingMatch[1]) as HeadingLevel)
      continue
    }
    if (/^title$/i.test(name) || /^title$/i.test(id)) {
      map.set(id, 1)
      continue
    }
    if (/^subtitle$/i.test(name) || /^subtitle$/i.test(id)) {
      map.set(id, 2)
      continue
    }
    const pPr = firstChild(style, 'pPr')
    const outline = pPr ? firstChild(pPr, 'outlineLvl') : undefined
    const lvl = outline ? Number(wAttr(outline, 'val')) : Number.NaN

    if (Number.isInteger(lvl) && lvl >= 0 && lvl <= 5) map.set(id, (lvl + 1) as HeadingLevel)
  }

  return map
}

export function parseNumberingMap(numberingXml: string | undefined): Map<string, boolean> {
  const orderedByNumId = new Map<string, boolean>()

  if (!numberingXml) return orderedByNumId
  const doc = parseXml(numberingXml)
  const abstractOrdered = new Map<string, boolean>()

  for (const node of Array.from(doc.getElementsByTagName('*'))) {
    if (node.localName === 'abstractNum') {
      const id = wAttr(node, 'abstractNumId')

      if (!id) continue
      const lvl = firstChild(node, 'lvl')
      const numFmt = lvl ? firstChild(lvl, 'numFmt') : undefined
      const fmt = wAttr(numFmt ?? node, 'val') ?? ''

      abstractOrdered.set(id, fmt !== '' && fmt !== 'bullet' && fmt !== 'none')
    } else if (node.localName === 'num') {
      const numId = wAttr(node, 'numId')
      const abs = firstChild(node, 'abstractNumId')
      const absId = abs ? wAttr(abs, 'val') : null

      if (numId && absId) orderedByNumId.set(numId, abstractOrdered.get(absId) ?? false)
    }
  }

  return orderedByNumId
}

export type DocxRels = { links: Map<string, string>; images: Map<string, DocxMediaPart> }

export function parseRels(
  relsXml: string | undefined,
  media: Record<string, DocxMediaPart>,
): DocxRels {
  const links = new Map<string, string>()
  const images = new Map<string, DocxMediaPart>()

  if (!relsXml) return { links, images }
  const doc = parseXml(relsXml)

  for (const rel of Array.from(doc.getElementsByTagName('*'))) {
    if (rel.localName !== 'Relationship') continue
    const id = rel.getAttribute('Id')
    const target = rel.getAttribute('Target') ?? ''
    const type = rel.getAttribute('Type') ?? ''
    const external = rel.getAttribute('TargetMode') === 'External'

    if (!id || !target) continue
    if (type.endsWith('/hyperlink') && external && SAFE_HREF.test(target.trim())) {
      links.set(id, target.trim())
    } else if (type.endsWith('/image') && !external && !target.includes('..')) {
      const normalized = target.startsWith('/') ? target.slice(1) : `word/${target}`
      const part = media[normalized]

      if (part) images.set(id, part)
    }
  }

  return { links, images }
}
