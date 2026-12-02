import type { BindingShare } from '../lib/bindingShare.ts'
import type { VercelBindResult, VercelIntegration } from '../types/vercel.ts'

export type WindowVercelApi = {
  atlasListVercelIntegrations(teamId: string): Promise<VercelIntegration[]>
  atlasStartVercelOAuth(teamId: string, share?: BindingShare): Promise<VercelBindResult>
  atlasCancelVercelOAuth(teamId: string): Promise<void>
  atlasUnbindVercelIntegration(teamId: string, integrationId: string): Promise<void>
}
