import { escapeHtml } from '@/routes/oauth/shared'
import {
  NOTICE_CSS,
  SCOPE_CSS,
  TEAM_CSS,
  redirectNotice,
  scopeNotice,
  teamPicker,
} from '@/routes/oauth/consent-pages'

import type { TeamOption } from '@/routes/oauth/consent-pages'
import type { AuthorizeParams } from '@/routes/oauth/authorize-validate'

// The team picker after an email-code sign-in without two-factor: the person is
// known, so their teams can be shown. The signed continuation token binds this
// step to that person, this client, and the original approval time.
export function teamChoicePage(
  params: AuthorizeParams,
  opts: {
    clientName: string | null
    token: string
    teams: TeamOption[]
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
</style></head>
<body><div class="card">
  <h1>Choose teams</h1>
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
    ${hidden('team_choice_token', opts.token)}
    ${opts.explicitTeamChoice ? hidden('require_team_choice', '1') : ''}
    ${teamPicker(params, opts, hidden)}
    <button type="submit">Continue</button>
  </form>
</div></body></html>`
}
