import { Hono } from 'hono'

import { handleDiscordInteraction } from '@/routes/discord/interactions'
import { createRouter } from '@/routes/registry/router'

const router = createRouter('/discord', new Hono())

router.handle('discord.interactions.create', handleDiscordInteraction)

export const discordRoutes = router.mount()
