// E2E_FILE_PREVIEW: tests both linked local files and runtime-browsed workspace files
// across the 750 KiB inline cap and the 5 MiB transfer-preview cap (#7256).
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function filePreview({ send, sessionId, text }) {
  if (!text.includes('E2E_FILE_PREVIEW')) return
  const dir = join(tmpdir(), 'nuphos-e2e-file-preview')
  const fits = join(dir, 'fits.txt')
  const binary = join(dir, 'archive.bin')
  const over = join(dir, 'over.txt')

  mkdirSync(dir, { recursive: true })
  writeFileSync(fits, `fits-first-line\n${'x'.repeat(900 * 1024)}\n`)
  writeFileSync(binary, Buffer.alloc(900 * 1024))
  writeFileSync(over, 'x'.repeat(5 * 1024 * 1024 + 1))

  const workspace = process.env.NUPHOS_RUNTIME_WORKSPACE || process.cwd()

  mkdirSync(workspace, { recursive: true })
  writeFileSync(join(workspace, 'workspace-anchor.txt'), 'anchor\n')
  writeFileSync(
    join(workspace, 'remote-fits.txt'),
    `remote-fits-first-line\n${'y'.repeat(1_100_000)}\n`,
  )
  writeFileSync(join(workspace, 'remote-archive.bin'), Buffer.alloc(1_100_000))
  writeFileSync(join(workspace, 'remote-over.txt'), 'z'.repeat(5 * 1024 * 1024 + 1))

  send({
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: {
          type: 'text',
          text:
            `[fits.txt](${fits}) [archive.bin](${binary}) [over.txt](${over}) ` +
            '[workspace-anchor.txt](/workspace/workspace-anchor.txt) ',
        },
      },
    },
  })
}
