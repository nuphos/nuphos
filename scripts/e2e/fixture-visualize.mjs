// E2E_VISUALIZE:<port>: the reply has an inline visualization with an Insert button,
// and visualizations that try to reach 127.0.0.1:<port> without a click (#5394).
export function visualize({ send, sessionId, text }) {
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
