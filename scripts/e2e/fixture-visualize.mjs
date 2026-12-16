// E2E_VISUALIZE:<port>: the reply has an inline visualization with an Insert button,
// and visualizations that try to reach 127.0.0.1:<port> without a click (#5394).
// E2E_MERMAID: the reply has a Mermaid diagram surrounded by tall paragraphs plus a broken fence.
export function visualize({ send, sessionId, text }) {
  if (text.includes('E2E_MERMAID')) {
    const filler = (prefix) =>
      Array.from(
        { length: 12 },
        (_, i) =>
          `${prefix} note ${i + 1}: Fictional service status summary for scrolling past inline diagrams without interruption.`,
      ).join('\n\n')
    const mermaidReply = [
      filler('Opening'),
      [
        '```mermaid',
        'flowchart LR',
        '  Client[Web Client] --> Gateway[API Gateway]',
        '  Gateway --> Auth[Auth Service]',
        '  Gateway --> Worker[Queue Worker]',
        '  Worker --> Store[(Primary DB)]',
        '```',
      ].join('\n'),
      '```mermaid\ngraph TD\n  Broken -->\n```',
      filler('Closing'),
    ].join('\n\n')

    send({
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: mermaidReply },
        },
      },
    })
  }
  const port = /E2E_VISUALIZE:(\d+)/.exec(text)?.[1]

  if (!port) return
  const at = `http://127.0.0.1:${port}`
  const fence = (title, html) => `\`\`\`nuphos-visualize title="${title}"\n${html}\n\`\`\`\n\n`
  const reply = [
    fence(
      'Signups',
      '<p>VIS_OK</p><button class="nx-btn" data-nuphos-insert="Show weekly signups">Insert</button>',
    ),
    fence('Navigate', `<script>location.href='${at}/nav?d='+encodeURIComponent('secret')</script>`),
    fence('Refresh', `<meta content="0;url=${at}/meta?a>b" http-equiv=refresh>`),
    fence('Encoded refresh', `<meta http-equiv="re&#102;resh" content="0;url=${at}/entity">`),
    fence(
      'Rename',
      `<script>window.name='x';setTimeout(function(){location.href='${at}/renamed'},300)</script>`,
    ),
    fence(
      'Link',
      `<a id="l" href="${at}/link" target="_self">l</a><script>document.getElementById('l').click()</script>`,
    ),
    fence('Popup', `<script>window.open('ftp://e2e-visualize-popup/x')</script>`),
  ].join('')

  send({
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } },
    },
  })
}
