import assert from 'node:assert/strict'
import { test } from 'node:test'

import { strToU8, zipSync } from 'fflate'

import { DocxError, DOCX_MAX_BYTES, unpackDocx } from './docxArchive.ts'

const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
])

test('unpackDocx extracts allowlisted XML and verified raster images while dropping macros and fake images', () => {
  const archive = zipSync({
    'word/document.xml': strToU8('<w:document><w:body/></w:document>'),
    'word/styles.xml': strToU8('<w:styles/>'),
    'word/vbaProject.bin': strToU8('macro'),
    'word/media/chart.svg': strToU8('<svg onload="alert(1)"/>'),
    'word/media/disguised.png': strToU8('<svg onload="alert(1)"/>'),
    'word/media/photo.png': TINY_PNG,
  })
  const parts = unpackDocx(archive)

  assert.equal(parts.xml['word/document.xml'], '<w:document><w:body/></w:document>')
  assert.equal(parts.xml['word/styles.xml'], '<w:styles/>')
  assert.equal('word/vbaProject.bin' in parts.xml, false)
  assert.equal('word/media/chart.svg' in parts.media, false)
  assert.equal('word/media/disguised.png' in parts.media, false)
  assert.equal(parts.media['word/media/photo.png']?.mime, 'image/png')
  assert.deepEqual(parts.media['word/media/photo.png']?.data, TINY_PNG)
})

test('unpackDocx classifies OLE2 password-protected files as encrypted and rejects oversized inputs', () => {
  const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00])

  assert.throws(
    () => unpackDocx(ole2),
    (err: unknown) => err instanceof DocxError && err.code === 'encrypted',
  )
  assert.throws(
    () => unpackDocx(new Uint8Array(DOCX_MAX_BYTES + 1)),
    (err: unknown) => err instanceof DocxError && err.code === 'too_large',
  )
  assert.throws(
    () => unpackDocx(new Uint8Array(0)),
    (err: unknown) => err instanceof DocxError && err.code === 'invalid',
  )
})

test('unpackDocx enforces entry count, expansion bounds, and requires word/document.xml', () => {
  const missingDoc = zipSync({ 'word/styles.xml': strToU8('<w:styles/>') })

  assert.throws(
    () => unpackDocx(missingDoc),
    (err: unknown) => err instanceof DocxError && err.code === 'invalid',
  )
  const many: Record<string, Uint8Array> = {
    'word/document.xml': strToU8('<w:document><w:body/></w:document>'),
  }

  for (let i = 0; i < 260; i++) many[`extra/${String(i)}.txt`] = strToU8('x')
  assert.throws(
    () => unpackDocx(zipSync(many)),
    (err: unknown) => err instanceof DocxError && err.code === 'invalid',
  )
  const hugeXml = zipSync({
    'word/document.xml': new Uint8Array(2 * 1024 * 1024 + 100).fill(0x20),
  })

  assert.throws(
    () => unpackDocx(hugeXml),
    (err: unknown) => err instanceof DocxError && err.code === 'invalid',
  )
})

test('unpackDocx never expands past a forged understated originalSize in the ZIP header', () => {
  const realPayload = new Uint8Array(2 * 1024 * 1024 + 4096).fill(0x20)
  const zip = zipSync({ 'word/document.xml': realPayload }, { level: 9 })
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)

  // Patch uncompressedSize in both the local file header (offset 22) and central directory.
  assert.equal(view.getUint32(0, true), 0x04034b50)
  view.setUint32(22, 16, true)
  let cd = -1

  for (let i = 0; i <= zip.length - 4; i++) {
    if (view.getUint32(i, true) === 0x02014b50) {
      cd = i
      break
    }
  }
  assert.ok(cd > 0, 'central directory header not found')
  view.setUint32(cd + 24, 16, true)

  // fflate allocates strictly to the declared originalSize; unpacking must either fail or stay <= 16 B.
  try {
    const parts = unpackDocx(zip)

    assert.ok(parts.xml['word/document.xml'].length <= 16)
  } catch (err) {
    assert.ok(err instanceof DocxError && err.code === 'invalid')
  }
})
