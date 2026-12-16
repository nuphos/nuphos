import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Window } from 'happy-dom'

import { DocxError } from './docxArchive.ts'
import { isDocxFile } from './docxPreview.ts'
import { parseDocxParts } from './docxXml.ts'

const dom = new Window()

globalThis.DOMParser = dom.DOMParser as unknown as typeof DOMParser

const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
])

test('isDocxFile recognizes .docx and OOXML MIME while excluding legacy .doc and macro formats', () => {
  const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

  assert.equal(isDocxFile('report.docx'), true)
  assert.equal(isDocxFile('REPORT.DOCX'), true)
  assert.equal(isDocxFile('mime-only', mime), true)
  assert.equal(isDocxFile('legacy.doc', mime), false)
  assert.equal(isDocxFile('macros.docm', mime), false)
  assert.equal(isDocxFile('template.dotx', mime), false)
  assert.equal(isDocxFile('template.dotm', mime), false)
  assert.equal(isDocxFile('notes.txt', 'text/plain'), false)
})

test('parseDocxParts extracts headings, inline styles, lists, tables, safe links, and safe images', () => {
  const blocks = parseDocxParts({
    xml: {
      'word/styles.xml': `<?xml version="1.0"?>
        <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>
          <w:style w:type="paragraph" w:styleId="H2"><w:name w:val="heading 2"/></w:style>
        </w:styles>`,
      'word/numbering.xml': `<?xml version="1.0"?>
        <w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
          <w:abstractNum w:abstractNumId="2"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
          <w:num w:numId="10"><w:abstractNumId w:val="1"/></w:num>
          <w:num w:numId="20"><w:abstractNumId w:val="2"/></w:num>
        </w:numbering>`,
      'word/_rels/document.xml.rels': `<?xml version="1.0"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rLinkOk" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/spec" TargetMode="External"/>
          <Relationship Id="rLinkBad" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>
          <Relationship Id="rImgOk" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/photo.png"/>
          <Relationship Id="rImgExt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://evil.example/pixel.png" TargetMode="External"/>
        </Relationships>`,
      'word/document.xml': `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                    xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                    xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
                    xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
          <w:body>
            <w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Quarterly Brief</w:t></w:r></w:p>
            <w:p>
              <w:r><w:rPr><w:b/></w:rPr><w:t>Summary: </w:t></w:r>
              <w:hyperlink r:id="rLinkOk"><w:r><w:t>Spec</w:t></w:r></w:hyperlink>
              <w:hyperlink r:id="rLinkBad"><w:r><w:t> Blocked</w:t></w:r></w:hyperlink>
            </w:p>
            <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="10"/></w:numPr></w:pPr><w:r><w:t>First step</w:t></w:r></w:p>
            <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="10"/></w:numPr></w:pPr><w:r><w:t>Second step</w:t></w:r></w:p>
            <w:p><w:r><w:drawing><wp:docPr name="Chart" descr="Sample figure"/><a:blip r:embed="rImgOk"/><a:blip r:embed="rImgExt"/></w:drawing></w:r></w:p>
            <w:tbl>
              <w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:p><w:r><w:t>Metric</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Value</w:t></w:r></w:p></w:tc></w:tr>
              <w:tr><w:tc><w:p><w:r><w:t>Latency</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>&lt;script&gt;alert(1)&lt;/script&gt;</w:t></w:r></w:p></w:tc></w:tr>
            </w:tbl>
          </w:body>
        </w:document>`,
    },
    media: { 'word/media/photo.png': { mime: 'image/png', data: TINY_PNG } },
  })

  assert.equal(blocks[0]?.type, 'heading')
  if (blocks[0]?.type === 'heading') assert.equal(blocks[0].level, 1)
  assert.equal(blocks[1]?.type, 'paragraph')
  if (blocks[1]?.type === 'paragraph') {
    assert.deepEqual(blocks[1].runs, [
      { text: 'Summary: ', bold: true },
      { text: 'Spec', href: 'https://example.com/spec' },
      { text: ' Blocked' },
    ])
  }
  assert.equal(blocks[2]?.type, 'list')
  if (blocks[2]?.type === 'list') {
    assert.equal(blocks[2].ordered, true)
    assert.equal(blocks[2].items.length, 2)
  }
  assert.equal(blocks[3]?.type, 'image')
  if (blocks[3]?.type === 'image') {
    assert.equal(blocks[3].alt, 'Sample figure')
    assert.deepEqual(blocks[3].data, TINY_PNG)
  }
  assert.equal(blocks[4]?.type, 'table')
  if (blocks[4]?.type === 'table') {
    assert.equal(blocks[4].rows[0]?.cells[0]?.header, true)
    assert.deepEqual(blocks[4].rows[1]?.cells[1]?.runs, [{ text: '<script>alert(1)</script>' }])
  }
})

test('parseDocxParts rejects DOCTYPE/ENTITY XML and returns empty array for contentless documents', () => {
  assert.throws(
    () =>
      parseDocxParts({
        xml: {
          'word/document.xml':
            '<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document><w:body/></w:document>',
        },
        media: {},
      }),
    (err: unknown) => err instanceof DocxError && err.code === 'invalid',
  )
  const empty = parseDocxParts({
    xml: {
      'word/document.xml':
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/></w:body></w:document>',
    },
    media: {},
  })

  assert.deepEqual(empty, [])
})
