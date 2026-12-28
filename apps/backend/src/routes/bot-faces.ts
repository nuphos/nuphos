import { Hono } from 'hono'

import { faceSvg } from '@/lib/agent/bot-faces'
import { createRouter } from '@/routes/registry/router'

const router = createRouter('/bot-faces', new Hono())

// Public, like uploaded avatars: <img> tags can't send a bearer token, and a Bot's face
// shows to teammates whatever their own list is. Only picking one is limited per team.
router.handle('botFaces.get', async (c) => {
  const match = /^([\w-]+)\.svg$/.exec(c.req.param('file'))
  const svg = match?.[1] ? await faceSvg(match[1]) : null

  if (!svg) return c.body(null, 404)

  return c.body(svg, 200, {
    'content-type': 'image/svg+xml',
    'cache-control': 'public, max-age=3600',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
  })
})

export const botFacesRoutes = router.mount()
