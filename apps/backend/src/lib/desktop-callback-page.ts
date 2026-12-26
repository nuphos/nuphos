// Connector OAuth callbacks must not end in a bare 302 to the nuphos:// deep
// link: a custom-scheme navigation never commits a document, so the provider's
// authorize page (and its submit spinner) would stay on screen forever. This
// page commits, then fires the same deep link from script.

import type { Context } from 'hono'

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

const PAGE_STYLE = `<style>
  *{box-sizing:border-box}
  body{font-family:Geist,-apple-system,'Segoe UI',Roboto,sans-serif;background:#18181b;color:#fff;display:flex;min-height:100vh;margin:0;align-items:center;justify-content:center;padding:24px}
  .card{background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.1);border-radius:12px;padding:32px;width:400px;max-width:100%;text-align:center}
  h1{font-size:19px;font-weight:600;margin:0 0 6px;letter-spacing:-.01em}
  p.sub{color:rgba(255,255,255,.65);font-size:13.5px;margin:0 0 20px;line-height:1.6}
  button.btn{border:0;cursor:pointer;font-family:inherit}
  .btn{display:inline-block;padding:10px 18px;border-radius:6px;background:#7d36ec;box-shadow:inset 0 -2px 0 #5621aa;color:#fff;font-size:14px;font-weight:500;text-decoration:none}
</style>`

const FAILURES: Record<string, string> = {
  access_denied: 'Access was denied on the sign-in page.',
  exchange_failed: 'The provider did not issue a token.',
  invalid_client: 'The provider refused the Client ID or secret.',
  invalid_scope: 'The provider refused the requested scopes.',
  invalid_state: 'This sign-in request expired or was already used.',
  mcp_server_url_changed: 'The MCP server URL changed.',
}

// The reason can come straight from the provider's query string, so only a
// spec-shaped code is ever repeated, which also keeps the note markup-free.
function failureReason(code: string): string {
  if (Object.hasOwn(FAILURES, code)) return `${FAILURES[code]} `
  const shaped = /^[a-z_]{1,64}$/u.exec(code)?.[0]

  return shaped ? `The error was ${shaped}. ` : ''
}

export function desktopCallbackPage(deepLink: string): string {
  const failure = URL.parse(deepLink)?.searchParams.get('error') ?? null
  const heading = failure === null ? 'Returning to Nuphos&hellip;' : 'Sign-in didn&rsquo;t finish'
  const note =
    failure === null
      ? "You can close this window. If the app didn't open, use the button below."
      : `${failureReason(failure)}Return to Nuphos to try again. If the app didn't open, use the button below.`
  const href = escapeHtml(deepLink)
  const js = JSON.stringify(deepLink).replaceAll('<', '\\u003c')

  return `<!doctype html>
<html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Nuphos</title>
<link rel="icon" href="https://nuphos.ai/favicon.svg" type="image/svg+xml" />
${PAGE_STYLE}</head>
<body><div class="card">
  <h1>${heading}</h1>
  <p class="sub">${note}</p>
  <a class="btn" href="${href}">Open Nuphos</a>
</div>
<script>location.href = ${js}</script>
</body></html>`
}

// Build the nuphos://<host> deep link from params and return the landing page
// as the response. Shared by every connector's OAuth /setup callback so the
// escaping boundary and page markup live in exactly one place.
export function desktopCallbackResponse(
  c: Context,
  baseUrl: string,
  params: Record<string, string>,
) {
  const u = new URL(baseUrl)

  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)

  return c.html(desktopCallbackPage(u.toString()))
}

/** Asks the person who finished GitHub's flow to confirm where the installation goes. */
export function githubInstallConfirmPage(args: {
  accountLogin: string
  teamName: string
  action: string
  state: string
}): string {
  return `<!doctype html>
<html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Nuphos</title>
<link rel="icon" href="https://nuphos.ai/favicon.svg" type="image/svg+xml" />
${PAGE_STYLE}</head>
<body><div class="card">
  <h1>Connect GitHub to Nuphos</h1>
  <p class="sub">Give the Nuphos team <strong>${escapeHtml(args.teamName)}</strong> access to the GitHub App installation on <strong>${escapeHtml(args.accountLogin)}</strong>? Only continue if you started this from that team.</p>
  <form method="post" action="${escapeHtml(args.action)}">
    <input type="hidden" name="state" value="${escapeHtml(args.state)}" />
    <button class="btn" type="submit">Connect</button>
  </form>
</div></body></html>`
}
