import { escapeHtml, isLoopbackHost } from '@/routes/oauth/shared'
import { isDecisionsOnlyScope } from '@/lib/oauth/metadata'

import type { AuthorizeParams } from '@/routes/oauth/authorize-validate'

// Hosts of MCP clients we recognise. Anything else may still be legitimate
// (self-hosted or other clients), so it is flagged rather than refused.
const KNOWN_CLIENT_HOSTS = new Set(['claude.ai', 'claude.com', 'chatgpt.com'])

/** Where the authorization code goes, so a look-alike app name cannot hide it. */
export function redirectNotice(redirectUri: string): string {
  const { hostname, host } = new URL(redirectUri)

  if (isLoopbackHost(hostname))
    return '<p class="dest">Returns to an app on <b>this computer</b>.</p>'
  const known = KNOWN_CLIENT_HOSTS.has(hostname)
  const warning = known
    ? ''
    : '<p class="warn">Unverified app. Only continue if you started this connection.</p>'

  return `<p class="dest">Returns to <b>${escapeHtml(host)}</b></p>${warning}`
}

export const SCOPE_CSS =
  '.scope{background:#0f1115;border:1px solid #2c333f;border-radius:8px;padding:8px 10px;font-size:12px;color:#c9d1d9;margin-top:6px}'

export const TEAM_CSS =
  '.teams{border:1px solid #2c333f;border-radius:8px;padding:8px 10px;margin-top:8px;font-size:12px;color:#c9d1d9}' +
  '.teams legend{padding:0 4px;color:#e6e6e6}.teams label{display:flex;align-items:center;gap:6px;margin:5px 0;font-size:12px;color:#c9d1d9}' +
  '.teams input{margin:0}.teams .hint{margin:4px 0 6px;color:#9aa4b2}'

/** What authorizing lets the app do. */
export function scopeNotice(scope: string): string {
  if (isDecisionsOnlyScope(scope)) {
    return (
      '<div class="scope">Scope: <b>' +
      `${escapeHtml(scope)}</b> — answer questions only. This app is limited to only listing sessions ` +
      'waiting for you with their open questions and answering an open question. It cannot start work, ' +
      'send general messages, stop sessions, or change credentials.</div>'
    )
  }

  return `<div class="scope">Scope: <b>${escapeHtml(scope)}</b> — talk to the Nuphos Agent on your behalf. This app can answer questions and approve actions for you, start Tasks that don't ask before acting, and turn on Full Access for existing Tasks and Bots.</div>`
}

export const NOTICE_CSS =
  '.dest{font-size:13px;color:#c9d1d9;margin:0 0 8px}.warn{font-size:12px;color:#f0b429;margin:0 0 12px}'

export type TeamOption = { id: string; name: string }

/**
 * Optional team restriction: unchecked means every team the person belongs to,
 * unless `explicitTeamChoice` asks for an explicit choice (after an invalid
 * team was requested, so an accidental empty selection cannot widen the grant).
 */
export function teamPicker(
  params: AuthorizeParams,
  opts: { teams?: TeamOption[]; explicitTeamChoice?: boolean },
  hidden: (name: string, value: string) => string,
): string {
  // Teams unknown yet (the email-code page before sign-in): keep requested ids.
  if (opts.teams === undefined) {
    return (params.teamIds ?? []).map((id) => hidden('team_ids', id)).join('')
  }
  if (!opts.teams.length) return ''
  const chosen = new Set(params.teamIds ?? [])
  const boxes = opts.teams
    .map(
      (team) =>
        `<label><input type="checkbox" name="team_ids" value="${escapeHtml(team.id)}"` +
        `${chosen.has(team.id) ? ' checked' : ''} />${escapeHtml(team.name)}</label>`,
    )
    .join('')
  const explicit = opts.explicitTeamChoice
    ? '<label><input type="checkbox" name="all_teams" value="1" />Allow all teams I belong to</label>'
    : ''
  const hint = opts.explicitTeamChoice
    ? 'Choose the teams to allow, or check “Allow all teams I belong to”.'
    : 'Leave all unchecked to allow every team you belong to.'

  return (
    '<fieldset class="teams"><legend>Limit this connection to teams (optional)</legend>' +
    `<p class="hint">${hint}</p>${boxes}${explicit}</fieldset>`
  )
}

export function consentPage(
  params: AuthorizeParams,
  opts: {
    clientName: string | null
    error?: string
    teams?: TeamOption[]
    explicitTeamChoice?: boolean
  },
): string {
  const hidden = (name: string, value: string) =>
    `<input type="hidden" name="${name}" value="${escapeHtml(value)}" />`
  const appName = escapeHtml(opts.clientName || 'An application')
  const errorHtml = opts.error
    ? `<p style="color:#c0392b;margin:0 0 12px">${escapeHtml(opts.error)}</p>`
    : ''

  return `<!doctype html>
<html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Authorize · Nuphos</title>
<style>
  body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#0f1115;color:#e6e6e6;display:flex;min-height:100vh;margin:0;align-items:center;justify-content:center}
  .card{background:#171a21;border:1px solid #262b36;border-radius:12px;padding:28px;width:360px;box-shadow:0 8px 30px rgba(0,0,0,.4)}
  h1{font-size:18px;margin:0 0 4px}
  p.sub{color:#9aa4b2;font-size:13px;margin:0 0 20px}
  label{display:block;font-size:12px;color:#9aa4b2;margin:14px 0 6px}
  input[type=email],input[type=text]{width:100%;box-sizing:border-box;padding:10px;border-radius:8px;border:1px solid #2c333f;background:#0f1115;color:#e6e6e6;font-size:14px}
  button{margin-top:18px;width:100%;padding:11px;border:0;border-radius:8px;background:#4f7cff;color:#fff;font-size:14px;font-weight:600;cursor:pointer}
  button.secondary{background:#2c333f;margin-top:8px}
  ${SCOPE_CSS}
  ${TEAM_CSS}
  ${NOTICE_CSS}
</style></head>
<body><div class="card">
  <h1>Authorize access</h1>
  <p class="sub"><b>${appName}</b> wants to connect to your Nuphos account.</p>
  ${redirectNotice(params.redirectUri)}
  ${errorHtml}
  ${scopeNotice(params.scope)}
  <form method="post" action="/oauth/authorize">
    ${hidden('response_type', 'code')}
    ${hidden('client_id', params.clientId)}
    ${hidden('redirect_uri', params.redirectUri)}
    ${hidden('state', params.state)}
    ${hidden('scope', params.scope)}
    ${hidden('code_challenge', params.codeChallenge)}
    ${hidden('code_challenge_method', 'S256')}
    ${hidden('resource', params.resource)}
    ${opts.explicitTeamChoice ? hidden('require_team_choice', '1') : ''}
    ${teamPicker(params, opts, hidden)}
    <label for="email">Email</label>
    <input id="email" name="email" type="email" autocomplete="email" required />
    <button type="button" class="secondary" id="send">Send code</button>
    <label for="code">Verification code</label>
    <input id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]*" required />
    <button type="submit">Authorize</button>
  </form>
  <script>
    document.getElementById('send').addEventListener('click', async () => {
      const email = document.getElementById('email').value.trim()
      if (!email) return
      const btn = document.getElementById('send')
      btn.disabled = true; btn.textContent = 'Sending…'
      try {
        const r = await fetch('/oauth/authorize/email', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        })
        btn.textContent = r.ok ? 'Code sent ✓' : 'Failed — retry'
      } catch { btn.textContent = 'Failed — retry' }
      finally { setTimeout(() => { btn.disabled = false }, 1500) }
    })
  </script>
</div></body></html>`
}

// The second step when the account has two-factor authentication: an email code,
// or consent from a session not verified recently, earned only a challenge
// (`mfaToken`), which this page trades with an authenticator or recovery code
// for the grant.
export function mfaPage(
  params: AuthorizeParams,
  opts: {
    clientName: string | null
    mfaToken: string
    error?: string
    explicitTeamChoice?: boolean
  },
): string {
  const hidden = (name: string, value: string) =>
    `<input type="hidden" name="${name}" value="${escapeHtml(value)}" />`
  const appName = escapeHtml(opts.clientName || 'An application')
  const errorHtml = opts.error
    ? `<p style="color:#c0392b;margin:0 0 12px">${escapeHtml(opts.error)}</p>`
    : ''

  return `<!doctype html>
<html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Authorize · Nuphos</title>
<style>
  body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#0f1115;color:#e6e6e6;display:flex;min-height:100vh;margin:0;align-items:center;justify-content:center}
  .card{background:#171a21;border:1px solid #262b36;border-radius:12px;padding:28px;width:360px;box-shadow:0 8px 30px rgba(0,0,0,.4)}
  h1{font-size:18px;margin:0 0 4px}
  p.sub{color:#9aa4b2;font-size:13px;margin:0 0 20px}
  label{display:block;font-size:12px;color:#9aa4b2;margin:14px 0 6px}
  input[type=text]{width:100%;box-sizing:border-box;padding:10px;border-radius:8px;border:1px solid #2c333f;background:#0f1115;color:#e6e6e6;font-size:14px}
  button{margin-top:18px;width:100%;padding:11px;border:0;border-radius:8px;background:#4f7cff;color:#fff;font-size:14px;font-weight:600;cursor:pointer}
  ${SCOPE_CSS}
  ${NOTICE_CSS}
  a.switch{display:block;margin-top:12px;font-size:12px;color:#9aa4b2;text-align:center}
</style></head>
<body><div class="card">
  <h1>Two-factor authentication</h1>
  <p class="sub">Enter the code from your authenticator app, or a recovery code, to let <b>${appName}</b> connect to your Nuphos account.</p>
  ${redirectNotice(params.redirectUri)}
  ${errorHtml}
  ${scopeNotice(params.scope)}
  <form method="post" action="/oauth/authorize">
    ${hidden('response_type', 'code')}
    ${hidden('client_id', params.clientId)}
    ${hidden('redirect_uri', params.redirectUri)}
    ${hidden('state', params.state)}
    ${hidden('scope', params.scope)}
    ${hidden('code_challenge', params.codeChallenge)}
    ${hidden('code_challenge_method', 'S256')}
    ${hidden('resource', params.resource)}
    ${hidden('mfa_token', opts.mfaToken)}
    ${opts.explicitTeamChoice ? hidden('require_team_choice', '1') : ''}
    ${(params.teamIds ?? []).map((id) => hidden('team_ids', id)).join('')}
    <label for="mfa_code">Authentication code</label>
    <input id="mfa_code" name="mfa_code" type="text" autocomplete="one-time-code" autofocus required />
    <button type="submit">Authorize</button>
  </form>
  <a class="switch" href="${escapeHtml(signInAgainUrl(params, opts.explicitTeamChoice))}">Sign in again</a>
</div></body></html>`
}

/** The authorize page with the email form, for another account or a fresh sign-in. */
function signInAgainUrl(params: AuthorizeParams, explicitTeamChoice = false): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    state: params.state,
    scope: params.scope,
    code_challenge: params.codeChallenge,
    code_challenge_method: 'S256',
    resource: params.resource,
    prompt: 'login',
  })

  for (const id of params.teamIds ?? []) query.append('team_ids', id)
  if (explicitTeamChoice) query.set('require_team_choice', '1')

  return `/oauth/authorize?${query.toString()}`
}

// Consent page for a browser that already has a valid Nuphos session cookie:
// no OTP, just an Authorize button. The hidden consent_token is the CSRF guard
// — see signConsentToken.
export function oneClickConsentPage(
  params: AuthorizeParams,
  opts: {
    clientName: string | null
    email: string
    consentToken: string
    teams?: TeamOption[]
    error?: string
    explicitTeamChoice?: boolean
  },
): string {
  const hidden = (name: string, value: string) =>
    `<input type="hidden" name="${name}" value="${escapeHtml(value)}" />`
  const appName = escapeHtml(opts.clientName || 'An application')
  const errorHtml = opts.error
    ? `<p style="color:#c0392b;margin:0 0 12px">${escapeHtml(opts.error)}</p>`
    : ''

  return `<!doctype html>
<html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Authorize · Nuphos</title>
<style>
  body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#0f1115;color:#e6e6e6;display:flex;min-height:100vh;margin:0;align-items:center;justify-content:center}
  .card{background:#171a21;border:1px solid #262b36;border-radius:12px;padding:28px;width:360px;box-shadow:0 8px 30px rgba(0,0,0,.4)}
  h1{font-size:18px;margin:0 0 4px}
  p.sub{color:#9aa4b2;font-size:13px;margin:0 0 20px}
  button{margin-top:18px;width:100%;padding:11px;border:0;border-radius:8px;background:#4f7cff;color:#fff;font-size:14px;font-weight:600;cursor:pointer}
  ${SCOPE_CSS}
  ${TEAM_CSS}
  ${NOTICE_CSS}
  .who{font-size:13px;color:#c9d1d9;margin:16px 0 0}
  a.switch{display:block;margin-top:12px;font-size:12px;color:#9aa4b2;text-align:center}
</style></head>
<body><div class="card">
  <h1>Authorize access</h1>
  <p class="sub"><b>${appName}</b> wants to connect to your Nuphos account.</p>
  ${redirectNotice(params.redirectUri)}
  ${errorHtml}
  ${scopeNotice(params.scope)}
  <p class="who">Signed in as <b>${escapeHtml(opts.email)}</b></p>
  <form method="post" action="/oauth/authorize">
    ${hidden('response_type', 'code')}
    ${hidden('client_id', params.clientId)}
    ${hidden('redirect_uri', params.redirectUri)}
    ${hidden('state', params.state)}
    ${hidden('scope', params.scope)}
    ${hidden('code_challenge', params.codeChallenge)}
    ${hidden('code_challenge_method', 'S256')}
    ${hidden('resource', params.resource)}
    ${hidden('consent_token', opts.consentToken)}
    ${opts.explicitTeamChoice ? hidden('require_team_choice', '1') : ''}
    ${teamPicker(params, opts, hidden)}
    <button type="submit">Authorize</button>
  </form>
  <a class="switch" href="${escapeHtml(signInAgainUrl(params, opts.explicitTeamChoice))}">Use a different account</a>
</div></body></html>`
}
