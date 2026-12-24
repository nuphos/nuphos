import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  nuphosDecodeStderr,
  nuphosParseCodePage,
  nuphosStderrTail,
} from '../image/codex-acp/stderr-tail.mjs'

// "拒绝访问。" ("Access is denied.") as cmd.exe writes it on a Simplified Chinese Windows.
const accessDenied = Buffer.from('bedcbef8b7c3cecaa1a3', 'hex')

const windowsTail = (maxChars, codePage) =>
  nuphosStderrTail(maxChars, 'win32', (bytes, truncated) =>
    nuphosDecodeStderr(bytes, truncated, () => codePage),
  )

test('Windows stderr in the GBK code page reads as Chinese, even split mid-character', () => {
  const tail = windowsTail(2048, 936)

  for (const byte of accessDenied) tail.push(Buffer.from([byte]))
  assert.equal(tail.text(), '拒绝访问。')
})

test('Windows stderr that is valid UTF-8 stays UTF-8 whatever the code page', () => {
  const tail = windowsTail(2048, 936)

  tail.push(Buffer.from('Error: 拒絕存取 ✓\n'))
  assert.equal(tail.text(), 'Error: 拒絕存取 ✓\n')
})

test('Windows stderr in a code page without a decoder falls back to lossy UTF-8', () => {
  const tail = windowsTail(2048, 437)

  tail.push(accessDenied)
  assert.equal(tail.text(), accessDenied.toString())
})

test('the Windows tail keeps the last characters and drops a UTF-8 character cut at its start', () => {
  const tail = windowsTail(4, 936)

  tail.push(Buffer.from('ab' + '界'.repeat(6)))
  assert.equal(tail.text(), '界界界界')
  assert.equal(
    nuphosDecodeStderr(Buffer.from('界x').subarray(1), true, () => 936),
    'x',
  )
})

test('a Windows code-page tail cut mid-character starts at the next whole character', () => {
  const cut = Buffer.concat([Buffer.from('bedc', 'hex'), Buffer.from('\n'), accessDenied])

  assert.equal(
    nuphosDecodeStderr(cut.subarray(1), true, () => 936),
    '\n拒绝访问。',
  )
  assert.equal(
    nuphosDecodeStderr(cut, true, () => 936),
    '\n拒绝访问。',
  )
  assert.equal(
    nuphosDecodeStderr(accessDenied, true, () => 936),
    '拒绝访问。',
  )
})

test('stderr off Windows is read exactly as upstream reads it', () => {
  const tail = nuphosStderrTail(3, 'linux', () => assert.fail('decoded off Windows'))
  let upstream = ''

  for (const chunk of [accessDenied, Buffer.from('ok'), Buffer.from('界')]) {
    tail.push(chunk)
    upstream = (upstream + chunk.toString()).slice(-3)
  }
  assert.equal(tail.text(), upstream)
})

test('the OEM code page comes from reg query output', () => {
  const output =
    '\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage\r\n    OEMCP    REG_SZ    936\r\n\r\n'

  assert.equal(nuphosParseCodePage(output), 936)
  assert.equal(
    nuphosParseCodePage('ERROR: The system was unable to find the specified registry key'),
    null,
  )
})
