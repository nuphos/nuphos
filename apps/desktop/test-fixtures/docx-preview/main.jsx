import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/index.css'
import { DownloadGroups } from '../../src/components/agent/panel/DownloadGroups'
import { ArtifactView } from '../../src/views/ArtifactView'
import { ToastProvider } from '../../src/components/ui/ToastProvider'
import { emptyDocxBytes, encryptedDocxBytes, largeDocxBytes } from './document.mjs'

const largeDocx = largeDocxBytes()
const names = [
  'briefing.docx',
  'locked.docx',
  'broken.docx',
  'empty.docx',
  'huge.docx',
  'legacy.doc',
  'macros.docm',
  'mime-only',
]
const group = {
  groupId: 'fixture-docx',
  direction: 'download',
  status: 'ready',
  label: null,
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 600000).toISOString(),
  files: names.map((fileName, i) => ({
    id: String(i),
    fileName,
    relPath: fileName,
    size: i === 0 || i === 7 ? largeDocx.length : i === 4 ? 6 * 1024 * 1024 : 512,
    status: 'ready',
    contentType:
      i === 7 ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : null,
  })),
}
const calls = []
Object.assign(window, {
  fixtureCalls: calls,
  fixtureDocxBytes: largeDocx.length,
  api: {
    fileTransferReadOne: async (args) => {
      calls.push(['read', args])
      if (args.fileId === '1') return encryptedDocxBytes()
      if (args.fileId === '2') return new Uint8Array([1, 2, 3])
      if (args.fileId === '3') return emptyDocxBytes()
      return largeDocx
    },
    fileTransferDownloadOne: async (args) => {
      calls.push(['download', args])
      return { saved: false }
    },
  },
})

function App() {
  const [artifact, setArtifact] = useState('')
  useEffect(() => {
    const open = (e) => setArtifact(decodeURIComponent(e.detail.split('/').pop()))
    window.addEventListener('nuphos:open-in-app', open)
    return () => window.removeEventListener('nuphos:open-in-app', open)
  }, [])
  return (
    <ToastProvider>
      <main className="min-h-screen bg-surface p-6 text-main">
        <h1 className="mb-4 text-xl">DOCX attachment preview · isolated fictional document</h1>
        <div className="grid gap-5" style={{ gridTemplateColumns: '420px 1fr' }}>
          <section data-testid="card">
            <DownloadGroups teamId="fixture-team" channelId="fixture-channel" groups={[group]} />
          </section>
          <section
            data-testid="dock"
            style={{ height: 760 }}
            className="flex h-[760px] min-w-0 flex-col overflow-hidden rounded-xl border border-line-control"
          >
            {artifact ? (
              <ArtifactView
                key={artifact}
                artifactId={artifact}
                teamId="fixture-team"
                onAskAgent={() => undefined}
              />
            ) : (
              <p className="p-4 text-sm text-tertiary">Select briefing.docx</p>
            )}
          </section>
        </div>
      </main>
    </ToastProvider>
  )
}
createRoot(document.getElementById('root')).render(<App />)
