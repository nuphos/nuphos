// E2E_FILE_PREVIEW (#7256: 750 KiB inline & 5 MiB transfer) and E2E_ANTIGRAVITY_ARTIFACT (#7244).
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  largeDocxBytes,
  smallDocxBytes,
} from '../../apps/desktop/test-fixtures/docx-preview/document.mjs'

const ARTIFACT_PATH_RECORD = join(tmpdir(), 'nuphos-e2e-antigravity-artifact.txt')

function sendChunk(send, sessionId, text) {
  send({
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    },
  })
}

export function filePreview({ send, sessionId, text }) {
  if (text.includes('E2E_ANTIGRAVITY_ARTIFACT')) {
    const workspace = process.env.NUPHOS_RUNTIME_WORKSPACE || process.cwd()
    const agyCli = join(dirname(workspace), 'antigravity-home', '.gemini', 'antigravity-cli')
    const brainDir = join(agyCli, 'brain', 'e2e-agy-conv-1')
    const artifact = join(brainDir, 'artifact-report.md')

    mkdirSync(join(brainDir, '.system_generated'), { recursive: true })
    writeFileSync(artifact, '# Antigravity artifact\n\nArtifact body from source task.\n')
    writeFileSync(join(brainDir, '.system_generated', 'internal.txt'), 'internal-only\n')
    writeFileSync(join(agyCli, 'antigravity-oauth-token'), 'synthetic-token\n')
    writeFileSync(ARTIFACT_PATH_RECORD, artifact)
    sendChunk(send, sessionId, `[artifact-report.md](file://${artifact}) `)
  }
  if (!text.includes('E2E_FILE_PREVIEW')) return
  const dir = join(tmpdir(), 'nuphos-e2e-file-preview')
  const fits = join(dir, 'fits.txt')
  const binary = join(dir, 'archive.bin')
  const over = join(dir, 'over.txt')
  const linkedDocx = join(dir, 'linked-brief.docx')
  const largeDocx = largeDocxBytes()

  mkdirSync(dir, { recursive: true })
  writeFileSync(fits, `fits-first-line\n${'x'.repeat(900 * 1024)}\n`)
  writeFileSync(binary, Buffer.alloc(900 * 1024))
  writeFileSync(over, 'x'.repeat(5 * 1024 * 1024 + 1))
  writeFileSync(linkedDocx, largeDocx)

  const workspace = process.env.NUPHOS_RUNTIME_WORKSPACE || process.cwd()

  mkdirSync(workspace, { recursive: true })
  writeFileSync(join(workspace, 'workspace-anchor.txt'), 'anchor\n')
  writeFileSync(
    join(workspace, 'remote-fits.txt'),
    `remote-fits-first-line\n${'y'.repeat(1_100_000)}\n`,
  )
  writeFileSync(join(workspace, 'remote-archive.bin'), Buffer.alloc(1_100_000))
  writeFileSync(join(workspace, 'remote-over.txt'), 'z'.repeat(5 * 1024 * 1024 + 1))
  writeFileSync(join(workspace, 'remote-small.docx'), smallDocxBytes())
  writeFileSync(join(workspace, 'remote-large.docx'), largeDocx)
  writeFileSync(join(workspace, 'remote-huge.docx'), Buffer.alloc(5 * 1024 * 1024 + 1))

  sendChunk(
    send,
    sessionId,
    `[fits.txt](${fits}) [archive.bin](${binary}) [over.txt](${over}) ` +
      `[linked-brief.docx](${linkedDocx}) ` +
      '[workspace-anchor.txt](/workspace/workspace-anchor.txt) ',
  )
}
