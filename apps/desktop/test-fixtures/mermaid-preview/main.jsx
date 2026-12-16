import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/index.css'
import { MessageResponse } from '../../src/components/agent/MessageResponse'
import { ToastProvider } from '../../src/components/ui/ToastProvider'

const SAMPLE_MD = `Here is the order fulfillment pipeline for our fictional storefront:

\`\`\`mermaid
flowchart LR
  A[Customer Order] --> B{Payment Valid?}
  B -->|Yes| C[Reserve Inventory]
  B -->|No| D[Notify Billing]
  C --> E[Pack Parcel]
  E --> F[Dispatch Carrier]
  F --> G[Deliver & Confirm]
\`\`\`

And a broken diagram that should stay readable as code:

\`\`\`mermaid
flowchart LR
  A --> --> B[[[invalid
\`\`\`

${Array.from({ length: 30 }, (_, i) => `Trailing paragraph ${i + 1}: additional conversation content below the diagram so scrolling is verifiable.`).join('\n\n')}
`

let zoomHandler = null
Object.assign(window, {
  fixtureZoomClaimed: false,
  triggerClaimedZoom: (step) => zoomHandler?.(step),
  api: {
    claimPageZoomKeys: (cb) => {
      window.fixtureZoomClaimed = true
      zoomHandler = cb
      return () => {
        window.fixtureZoomClaimed = false
        if (zoomHandler === cb) zoomHandler = null
      }
    },
  },
})

function App() {
  const [streaming, setStreaming] = useState(false)
  const [markdown, setMarkdown] = useState(SAMPLE_MD)
  window.setFixtureStreaming = setStreaming
  window.setFixtureMarkdown = setMarkdown
  return (
    <ToastProvider>
      <div className="flex flex-col bg-main p-6" style={{ height: '100vh', overflow: 'hidden' }}>
        <div
          data-testid="chat-scroller"
          className="mx-auto w-full flex-1 rounded-lg border border-line-control bg-surface-sheet p-6"
          style={{ maxWidth: 760, minHeight: 0, overflowY: 'auto' }}
        >
          <MessageResponse streaming={streaming}>{markdown}</MessageResponse>
        </div>
      </div>
    </ToastProvider>
  )
}

createRoot(document.getElementById('root')).render(<App />)
