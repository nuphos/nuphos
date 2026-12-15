// E2E_FILE_PREVIEW: the reply links two files on this computer, one inside the Files
// preview limit and one a byte over it (#6043).
// E2E_ANTIGRAVITY_ARTIFACT / E2E_CROSS_CONV_ARTIFACT: writes an Antigravity brain artifact
// plus openab's thread_map.json mapping for the current session so real-backend e2e can
// verify own-conversation and same-owner cross-conversation preview (#7244).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const ARTIFACT_CONV_ID = 'e2e-agy-conv-1'
const ARTIFACT_PATH_RECORD = join(tmpdir(), 'nuphos-e2e-antigravity-artifact.txt')

function findOpenabKey(userDir, sessionId) {
  for (const name of readdirSync(userDir)) {
    if (!name.startsWith('openab-home-')) continue
    try {
      const file = join(userDir, name, '.openab', 'thread_map.json')
      const map = JSON.parse(readFileSync(file, 'utf8'))
      const hit = Object.entries(map).find(([, value]) => value === sessionId)

      if (hit) return hit[0]
    } catch {
      // Missing or unreadable thread_map.json in another provider home.
    }
  }

  return null
}

function sendChunk(send, sessionId, text) {
  send({
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    },
  })
}

function antigravityArtifact({ send, sessionId, text }) {
  const isOwn = text.includes('E2E_ANTIGRAVITY_ARTIFACT')
  const isCross = text.includes('E2E_CROSS_CONV_ARTIFACT')

  if (!isOwn && !isCross) return
  const workspace = process.env.NUPHOS_RUNTIME_WORKSPACE || process.cwd()
  const userDir = dirname(workspace)
  const brainDir = join(
    userDir,
    'antigravity-home',
    '.gemini',
    'antigravity-cli',
    'brain',
    ARTIFACT_CONV_ID,
  )
  const artifact = join(brainDir, 'artifact-report.md')

  if (isOwn) {
    const openabKey = findOpenabKey(userDir, sessionId)

    if (!openabKey) throw new Error(`No openab thread_map entry for session ${sessionId}`)
    const agyMapDir = join(userDir, 'openab-home-antigravity', '.openab')
    const agyMapFile = join(agyMapDir, 'thread_map.json')
    let existing = {}

    try {
      existing = JSON.parse(readFileSync(agyMapFile, 'utf8'))
    } catch {
      // First artifact mapping in this e2e stack.
    }
    mkdirSync(agyMapDir, { recursive: true })
    writeFileSync(agyMapFile, JSON.stringify({ ...existing, [openabKey]: ARTIFACT_CONV_ID }))
    mkdirSync(join(brainDir, '.system_generated'), { recursive: true })
    writeFileSync(artifact, '# Antigravity artifact\n\nArtifact body from source task.\n')
    writeFileSync(join(brainDir, '.system_generated', 'internal.txt'), 'internal-only\n')
    writeFileSync(
      join(workspace, 'project-note.md'),
      '# Project note\n\nInside project workspace.\n',
    )
    writeFileSync(ARTIFACT_PATH_RECORD, artifact)
    sendChunk(
      send,
      sessionId,
      `[artifact-report.md](file://${artifact}) [project-note.md](/workspace/project-note.md) [gone-note.md](/workspace/gone-note.md) `,
    )
  }
  if (isCross) sendChunk(send, sessionId, `[artifact-report.md](file://${artifact}) `)
}

export function filePreview({ send, sessionId, text }) {
  antigravityArtifact({ send, sessionId, text })
  if (!text.includes('E2E_FILE_PREVIEW')) return
  const dir = join(tmpdir(), 'nuphos-e2e-file-preview')
  const fits = join(dir, 'fits.txt')
  const over = join(dir, 'over.txt')

  mkdirSync(dir, { recursive: true })
  writeFileSync(fits, `fits-first-line\n${'x'.repeat(600 * 1024)}\n`)
  writeFileSync(over, 'x'.repeat(750 * 1024 + 1))
  sendChunk(send, sessionId, `[fits.txt](${fits}) [over.txt](${over}) `)
}
