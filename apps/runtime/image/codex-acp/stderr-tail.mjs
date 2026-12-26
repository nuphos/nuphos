import { execFileSync as nuphosExecFileSync } from 'node:child_process'

// On Windows, Codex's stderr (or cmd.exe's, when it runs a codex.cmd shim)
// comes in the system code page, not UTF-8, so upstream's data.toString()
// turns a Chinese "Access is denied." into U+FFFD. Keep the raw bytes and
// decode them only when the adapter reports a death. Elsewhere, keep
// upstream's tail exactly.
const NUPHOS_CODE_PAGE_ENCODINGS = { 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5' }
const NUPHOS_UTF8_MAX_BYTES = 4

let nuphosCodePage

// The OEM code page console programs write in when nobody ran chcp. Read once,
// only when stderr is not UTF-8; null when the registry cannot say.
function nuphosWindowsCodePage() {
  if (nuphosCodePage === undefined) {
    try {
      nuphosCodePage = nuphosParseCodePage(nuphosReadCodePage())
    } catch {
      nuphosCodePage = null
    }
  }
  return nuphosCodePage
}

// `reg query` prints "    OEMCP    REG_SZ    936".
export function nuphosParseCodePage(output) {
  return Number(/^\s*OEMCP\s+REG_SZ\s+(\d+)\s*$/mu.exec(output)?.[1]) || null
}

function nuphosReadCodePage() {
  return nuphosExecFileSync(
    'reg',
    ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'OEMCP'],
    { encoding: 'utf8', timeout: 2000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
  )
}

// UTF-8 when the bytes are valid UTF-8, else the code page's encoding, else
// upstream's lossy UTF-8. A tail cut mid-character drops the cut bytes.
export function nuphosDecodeStderr(bytes, truncated = false, codePage = nuphosWindowsCodePage) {
  let start = 0
  while (truncated && start < NUPHOS_UTF8_MAX_BYTES - 1 && (bytes[start] & 0xc0) === 0x80) start++
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start))
  } catch {}
  const encoding = NUPHOS_CODE_PAGE_ENCODINGS[codePage()]
  if (encoding) {
    try {
      return new TextDecoder(encoding).decode(bytes.subarray(nuphosCodePageStart(bytes, truncated)))
    } catch {}
  }
  return bytes.toString()
}

// Whether a cut tail starts on a lead or a trail byte cannot be told from the
// byte alone, so a cut tail starts at its first byte below 0x40, which these
// double-byte code pages never use as a trail byte, so it always starts a
// character. A tail with no such byte is decoded whole.
function nuphosCodePageStart(bytes, truncated) {
  if (!truncated) return 0
  const start = bytes.findIndex((byte) => byte < 0x40)
  return start === -1 ? 0 : start
}

// The last maxChars characters Codex wrote to stderr: push takes each chunk,
// text reads the tail.
export function nuphosStderrTail(
  maxChars,
  platform = process.platform,
  decode = nuphosDecodeStderr,
) {
  if (platform !== 'win32') {
    let stderr = ''
    return {
      push: (data) => {
        stderr = (stderr + data.toString()).slice(-maxChars)
      },
      text: () => stderr,
    }
  }
  const maxBytes = maxChars * NUPHOS_UTF8_MAX_BYTES
  let bytes = Buffer.alloc(0)
  let truncated = false
  return {
    push: (data) => {
      bytes = Buffer.concat([bytes, data])
      if (bytes.length > maxBytes) {
        bytes = bytes.subarray(-maxBytes)
        truncated = true
      }
    },
    text: () => decode(bytes, truncated).slice(-maxChars),
  }
}
