import { Hono } from 'hono'

import { config } from '@/config'
import { getAwsOidcDiscovery, getAwsOidcJwks, isAwsOidcConfigured } from '@/lib/byos/aws-oidc'
import { AppError } from '@/lib/errors'
import { internalJwks } from '@/lib/internal-token'
import {
  buildAuthorizationServerMetadata,
  buildProtectedResourceMetadata,
} from '@/lib/oauth/metadata'
import { createRouter } from '@/routes/registry/router'

// Public, unauthenticated OIDC issuer metadata. AWS STS fetches these to
// validate web-identity tokens minted for BYOS AssumeRoleWithWebIdentity, so
// they must stay reachable without any Nuphos auth.
const router = createRouter('/.well-known', new Hono())

// ── MCP OAuth discovery (RFC 9728 Protected Resource Metadata + RFC 8414
// Authorization Server Metadata). Public and unauthenticated so an MCP client
// can bootstrap the auth flow from the 401 challenge on /mcp. ──
router.handle('wellKnown.oauthProtectedResource.list', (c) => {
  c.header('Cache-Control', 'public, max-age=300')

  return c.json(buildProtectedResourceMetadata(config.auth.publicBaseUrl))
})
// Clients also probe the resource-suffixed variant (…/oauth-protected-resource/mcp).
router.handle('wellKnown.oauthProtectedResource.mcp.list', (c) => {
  c.header('Cache-Control', 'public, max-age=300')

  return c.json(buildProtectedResourceMetadata(config.auth.publicBaseUrl))
})
router.handle('wellKnown.oauthAuthorizationServer.list', (c) => {
  c.header('Cache-Control', 'public, max-age=300')

  return c.json(
    buildAuthorizationServerMetadata(config.auth.publicBaseUrl, config.auth.oauthAuthorizeBaseUrl),
  )
})

function requireOidcConfigured(): void {
  if (!isAwsOidcConfigured()) {
    throw new AppError(404, 'oidc_not_configured', 'OIDC issuer is not configured')
  }
}

router.handle('wellKnown.openidConfiguration.list', (c) => {
  requireOidcConfigured()
  c.header('Cache-Control', 'public, max-age=300')

  return c.json(getAwsOidcDiscovery())
})

// Short max-age so a signing-key rotation propagates quickly; keep the old key
// reachable until all outstanding tokens (tokenTtlSec) have expired.
router.handle('wellKnown.jwksJson.list', (c) => {
  requireOidcConfigured()
  c.header('Cache-Control', 'public, max-age=300')

  return c.json(getAwsOidcJwks())
})

// JWKS of the internal issuer that signs conversation tokens. It is served
// apart from the cloud federation JWKS above and must never be merged into it:
// clouds accept a token signed by any key in a trusted issuer's JWKS.
const internalRouter = createRouter('/internal/.well-known', new Hono())

internalRouter.handle('internal.wellKnown.jwksJson.list', (c) => {
  c.header('Cache-Control', 'public, max-age=300')

  return c.json(internalJwks())
})

export const wellKnownRoutes = router.mount()

export const internalWellKnownRoutes = internalRouter.mount()
