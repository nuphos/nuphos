import { loadCanvaInfo } from './canvaLoader'
import { loadFigmaInfo } from './figmaLoader'
import { loadSupabaseInfo } from './supabaseLoader'
import { loadVercelInfo } from './vercelLoader'

export const composioLoaders = {
  figma: loadFigmaInfo,
  supabase: loadSupabaseInfo,
  vercel: loadVercelInfo,
  canva: loadCanvaInfo,
}
