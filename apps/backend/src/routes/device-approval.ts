import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'

import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { authenticateSession, signInTime } from '@/lib/identity/auth'
import { decideDeviceLogin, findPendingDeviceLogin } from '@/lib/identity/device-login'
import { deviceGuessQuota, redisQuota } from '@/lib/identity/device-login-quota'
import { verifySecondFactor } from '@/lib/identity/mfa'
import { isRecentlyVerified, markVerified } from '@/lib/identity/step-up'
import { providerSettings, SOCIAL_PROVIDERS } from '@/lib/identity/social'
import { createRouter } from '@/routes/registry/router'

import type { Quota } from '@/lib/identity/device-login-quota'
import type { SocialProvider } from '@/lib/identity/social'
import type { Context } from 'hono'

/** Where `nuphos login` sends people on a server with its own OIDC provider. */
export const DEVICE_PAGE_PATH = '/auth/social/device'

export const STYLE =
  'body{font:17px system-ui;max-width:400px;margin:12vh auto;padding:24px}a,button,input{display:block;box-sizing:border-box;width:100%;padding:14px;margin:12px 0;border:1px solid;border-radius:8px;font:inherit;color:inherit;background:none;text-decoration:none;text-align:center}code{font-size:20px;letter-spacing:2px}.muted{opacity:.7;font-size:15px}'

export function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, (ch) => `&#${String(ch.charCodeAt(0))};`)
}

function page(body: string) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Approve sign-in</title><style>${STYLE}</style><h1>Approve a sign-in</h1>${body}</html>`
}

export function providerName(provider: SocialProvider) {
  if (provider === 'oidc') return config.auth.oidc.name

  return provider === 'google' ? 'Google' : 'Apple'
}

/**
 * For a form that acts on a cookie or a challenge. Sec-Fetch-Site refuses another site, and a
 * same-site page on another host. Not Origin: under these routes' `Referrer-Policy: no-referrer`
 * browsers send `Origin: null` even from our own page.
 */
export function requireOwnPage(c: Context) {
  const site = c.req.header('sec-fetch-site')

  if (site && site !== 'same-origin')
    throw new AppError(403, 'forbidden', 'Submit this from its own page only')
}

async function signedIn(c: Context) {
  const token = getCookie(c, '__Host-nuphos-social')

  return token ? await authenticateSession(token) : null
}

async function signInLinks(next: string, switching = false) {
  const offered = await Promise.all(
    SOCIAL_PROVIDERS.map((p) =>
      providerSettings(p).then(
        () => p,
        () => null,
      ),
    ),
  )

  return offered
    .filter((p): p is SocialProvider => p !== null)
    .map((p) =>
      switching
        ? `<a href="${p}/start?prompt=login&amp;next=${encodeURIComponent(next)}">Use another ${escapeHtml(providerName(p))} account</a>`
        : `<a href="${p}/start?next=${encodeURIComponent(next)}">Continue with ${escapeHtml(providerName(p))}</a>`,
    )
    .join('')
}

/** Only a return to this page survives sign-in, so the parameter cannot redirect anywhere else. */
export function safeNext(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length > 200) return undefined
  const url = new URL(raw, 'http://local')

  if (url.origin !== 'http://local' || url.pathname !== DEVICE_PAGE_PATH) return undefined

  return url.pathname + url.search
}

// Cloudflare's Email Obfuscation would swap the address for a script this page's CSP blocks.
const showEmail = (email: string) => `<!--email_off-->${escapeHtml(email)}<!--/email_off-->`

/** Asks for the second factor in place, so approving goes on from the same terminal code. */
function secondFactorPage(code: string, error?: string) {
  const problem = error ? `<p>${escapeHtml(error)}</p>` : ''

  return page(
    `${problem}<p>To approve this sign-in, enter the code from your authenticator app, or a recovery code.</p><form method="post"><input type="hidden" name="code" value="${escapeHtml(code)}"><input name="mfa_code" aria-label="Authentication code" autocomplete="one-time-code" autofocus required><button name="decision" value="approve">Approve</button><button name="decision" value="deny" formnovalidate>Deny</button></form>`,
  )
}

/** Approves personal sign-ins only; agent tokens are approved through `/auth/device/approve`. */
export function createDeviceApproval(quota: Quota = redisQuota) {
  const router = createRouter('/auth/social/device', new Hono())

  router.handle('auth.social.device.list', async (c) => {
    const code = c.req.query('code')?.trim() ?? ''
    const user = (await signedIn(c))?.user
    const next = code ? `${DEVICE_PAGE_PATH}?code=${encodeURIComponent(code)}` : DEVICE_PAGE_PATH

    if (!user) {
      const links = await signInLinks(next)

      if (!links)
        throw new AppError(503, 'provider_unavailable', 'Social sign-in is not configured')

      return c.html(page(`<p>Sign in first, then enter the code your terminal shows.</p>${links}`))
    }
    if (code) await deviceGuessQuota(user.id, quota)
    const pending = code ? await findPendingDeviceLogin(code) : null
    const signedInAs = `<p class="muted">Signed in as ${showEmail(user.email)}</p>`
    const switchLinks = await signInLinks(next, true)

    if (!pending) {
      return c.html(
        page(
          `${signedInAs}${code ? '<p>That code is wrong or has expired.</p>' : ''}<form method="get"><input name="code" placeholder="ABCD-EFGH" autocomplete="off" autofocus required><button>Continue</button></form>${switchLinks}`,
        ),
      )
    }
    const from = pending.requesterIp ? ` from ${escapeHtml(pending.requesterIp)}` : ''

    return c.html(
      page(
        `<p><b>${escapeHtml(pending.clientName)}</b>${from} wants to sign in to Nuphos as <b>${showEmail(user.email)}</b>.</p><p>Code <code>${escapeHtml(code.toUpperCase())}</code></p><p class="muted">This signs the terminal in as you; agent tokens are not offered here. Approve only a code you started yourself.</p><form method="post"><input type="hidden" name="code" value="${escapeHtml(code)}"><button name="decision" value="approve">Approve</button><button name="decision" value="deny">Deny</button></form>${switchLinks}`,
      ),
    )
  })

  router.handle('auth.social.device.create', async (c) => {
    // The session cookie is SameSite=Lax, so a cross-site form never carries it either.
    requireOwnPage(c)
    const signedInAt = signInTime()
    const identity = await signedIn(c)

    if (!identity) throw new AppError(401, 'unauthorized', 'Sign in first')
    const { user, sessionId } = identity

    await deviceGuessQuota(user.id, quota)
    const form = await c.req.parseBody()
    const deny = form.decision === 'deny'

    if (!deny && !(await isRecentlyVerified(user.id, sessionId))) {
      const code = typeof form.code === 'string' ? form.code : ''

      if (!form.mfa_code) return c.html(secondFactorPage(code))
      try {
        await verifySecondFactor(user.id, form.mfa_code)
      } catch (error) {
        if (!(error instanceof AppError)) throw error

        return c.html(secondFactorPage(code, error.message), 400)
      }
      if (sessionId) await markVerified(sessionId)
    }
    await decideDeviceLogin(form.code, user, { decision: deny ? 'deny' : 'personal' }, signedInAt)

    return c.html(
      page(
        deny
          ? '<p>Denied. The terminal will not be signed in.</p>'
          : '<p>Approved. Return to your terminal.</p>',
      ),
    )
  })

  return router
}

export const deviceApproval = createDeviceApproval()
