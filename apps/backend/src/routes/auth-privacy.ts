/** The account's privacy choices: AI data sharing consent and the usage data setting. */
import { Hono } from 'hono'

import { readAIConsent, saveAIConsent, shownConsentVersion } from '@/lib/identity/ai-consent'
import { saveUsageData } from '@/lib/identity/usage-data'
import { requireAuth } from '@/middleware/auth'
import { createRouter } from '@/routes/registry/router'

import type { AuthVariables } from '@/middleware/auth'

const router = createRouter('/auth', new Hono<{ Variables: AuthVariables }>())

export { router as authPrivacy }

// Answers for the notice the client shows; clients that send no known version get AI_CONSENT_VERSION.
router.handle('auth.aiConsent.list', requireAuth, async (c) =>
  c.json(
    await readAIConsent(
      c.get('userId'),
      shownConsentVersion(c.req.header('x-nuphos-ai-consent-version')),
    ),
  ),
)

router.handle('auth.aiConsent.put', requireAuth, async (c) =>
  c.json(await saveAIConsent(c.get('userId'), await c.req.json().catch(() => null))),
)

router.handle('auth.usageData.put', requireAuth, async (c) =>
  c.json(await saveUsageData(c.get('userId'), await c.req.json().catch(() => null))),
)
