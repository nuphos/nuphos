import { strToU8, zipSync } from 'fflate'

function crc32(bytes) {
  let crc = 0xffffffff

  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i]
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }

  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)

  view.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))

  return out
}

function adler32(bytes) {
  let a = 1
  let b = 0

  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521
    b = (b + a) % 65521
  }

  return ((b << 16) | a) >>> 0
}

// Stored (uncompressed) zlib stream inside a valid PNG produces a crisp graphic
// whose exact byte size keeps the resulting .docx archive > 750 KiB (~850 KiB).
function samplePng(width = 640, height = 340) {
  const stride = 1 + width * 4
  const raw = new Uint8Array(stride * height)

  for (let y = 0; y < height; y++) {
    const row = y * stride

    raw[row] = 0
    for (let x = 0; x < width; x++) {
      const i = row + 1 + x * 4
      const bar =
        y > 60 &&
        y < 290 &&
        ((x > 70 && x < 140 && y > 170) ||
          (x > 180 && x < 250 && y > 130) ||
          (x > 290 && x < 360 && y > 95) ||
          (x > 400 && x < 470 && y > 145) ||
          (x > 510 && x < 580 && y > 75))

      if (bar) {
        raw[i] = 37
        raw[i + 1] = 99
        raw[i + 2] = 235
        raw[i + 3] = 255
      } else {
        raw[i] = 248 - Math.floor((y / height) * 12)
        raw[i + 1] = 250 - Math.floor((y / height) * 8)
        raw[i + 2] = 252
        raw[i + 3] = 255
      }
    }
  }
  const blocks = []

  for (let offset = 0; offset < raw.length; offset += 65535) {
    const slice = raw.subarray(offset, Math.min(offset + 65535, raw.length))
    const last = offset + slice.length >= raw.length ? 1 : 0
    const hdr = new Uint8Array(5)

    hdr[0] = last
    hdr[1] = slice.length & 0xff
    hdr[2] = (slice.length >>> 8) & 0xff
    hdr[3] = ~slice.length & 0xff
    hdr[4] = (~slice.length >>> 8) & 0xff
    blocks.push(hdr, slice)
  }
  const zlibLen = 2 + blocks.reduce((n, b) => n + b.length, 0) + 4
  const zlib = new Uint8Array(zlibLen)

  zlib[0] = 0x78
  zlib[1] = 0x01
  let pos = 2

  for (const b of blocks) {
    zlib.set(b, pos)
    pos += b.length
  }
  new DataView(zlib.buffer).setUint32(pos, adler32(raw))
  const ihdr = new Uint8Array(13)
  const iv = new DataView(ihdr.buffer)

  iv.setUint32(0, width)
  iv.setUint32(4, height)
  ihdr[8] = 8
  ihdr[9] = 6
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const chunks = [
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib),
    pngChunk('IEND', new Uint8Array(0)),
  ]
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
  let off = 0

  for (const c of chunks) {
    out.set(c, off)
    off += c.length
  }

  return out
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
</Types>`

const STYLES = `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>
</w:styles>`

const NUMBERING = `<?xml version="1.0" encoding="UTF-8"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
  <w:abstractNum w:abstractNumId="2"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num>
</w:numbering>`

const RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rLink1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/release-notes" TargetMode="External"/>
  <Relationship Id="rLinkUnsafe" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>
  <Relationship Id="rImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/throughput.png"/>
</Relationships>`

const DOCUMENT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Northstar Q4 Operations Brief</w:t></w:r></w:p>
    <w:p>
      <w:r><w:t>Fictional sample document verifying </w:t></w:r>
      <w:r><w:rPr><w:b/></w:rPr><w:t>read-only Word preview</w:t></w:r>
      <w:r><w:t> with </w:t></w:r>
      <w:r><w:rPr><w:i/></w:rPr><w:t>inline styling</w:t></w:r>
      <w:r><w:t>, </w:t></w:r>
      <w:r><w:rPr><w:rFonts w:ascii="Menlo"/></w:rPr><w:t>inline-code</w:t></w:r>
      <w:r><w:t>, and a </w:t></w:r>
      <w:hyperlink r:id="rLink1"><w:r><w:t>release checklist</w:t></w:r></w:hyperlink>
      <w:r><w:t> (</w:t></w:r>
      <w:hyperlink r:id="rLinkUnsafe"><w:r><w:t>inert unsafe link</w:t></w:r></w:hyperlink>
      <w:r><w:t>).</w:t></w:r>
    </w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Key Milestones</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Complete staging rollout across regional clusters</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Verify backup retention and alert routing</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Quarterly Metrics</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc><w:p><w:r><w:t>Region</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Availability</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Notes</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>us-west</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>99.98%</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Zero Sev-1 incidents</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>eu-central</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>99.95%</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>&lt;script&gt;globalThis.docxExecuted=true&lt;/script&gt;</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Throughput Trend</w:t></w:r></w:p>
    <w:p><w:r><w:drawing><wp:docPr name="Chart" descr="Fictional regional throughput bar chart"/><a:blip r:embed="rImg1"/></w:drawing></w:r></w:p>
  </w:body>
</w:document>`

/** Returns a valid >750 KiB fictional .docx with embedded PNG graphic, table, lists, and styles. */
export function largeDocxBytes() {
  const png = samplePng()

  return zipSync(
    {
      '[Content_Types].xml': strToU8(CONTENT_TYPES),
      'word/document.xml': strToU8(DOCUMENT_XML),
      'word/styles.xml': strToU8(STYLES),
      'word/numbering.xml': strToU8(NUMBERING),
      'word/_rels/document.xml.rels': strToU8(RELS),
      'word/media/throughput.png': [png, { level: 0 }],
    },
    { level: 0 },
  )
}

export function emptyDocxBytes() {
  return zipSync({
    '[Content_Types].xml': strToU8(CONTENT_TYPES),
    'word/document.xml': strToU8(
      '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/></w:body></w:document>',
    ),
  })
}

export function encryptedDocxBytes() {
  return new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00, 0x00, 0x00])
}

const SMALL_DOCUMENT_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Northstar Quick Notes</w:t></w:r></w:p>
    <w:p><w:r><w:t>Compact fictional memo rendered inline under the 750 KiB cap.</w:t></w:r></w:p>
  </w:body>
</w:document>`

/** Returns a compact (<750 KiB) valid fictional .docx for inline Files-panel preview checks. */
export function smallDocxBytes() {
  return zipSync({
    '[Content_Types].xml': strToU8(CONTENT_TYPES),
    'word/document.xml': strToU8(SMALL_DOCUMENT_XML),
    'word/styles.xml': strToU8(STYLES),
  })
}
