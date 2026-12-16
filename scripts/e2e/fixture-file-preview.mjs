// E2E_FILE_PREVIEW: the reply links two files on this computer, one inside the Files
// preview limit and one a byte over it (#6043).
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
  send({
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: {
          type: 'text',
          text: `[fits.txt](${fits}) [archive.bin](${binary}) [over.txt](${over}) `,
        },
      },
    },
  })
}
