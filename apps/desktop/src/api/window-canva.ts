import type { BindingShare } from '../lib/bindingShare.ts'
import type { CanvaBindResult, CanvaIntegration } from '../types/canva.ts'

export type WindowCanvaApi = {
  atlasListCanvaIntegrations(teamId: string): Promise<CanvaIntegration[]>
  atlasStartCanvaOAuth(teamId: string, share?: BindingShare): Promise<CanvaBindResult>
  atlasCancelCanvaOAuth(teamId: string): Promise<void>
  atlasUnbindCanvaIntegration(teamId: string, integrationId: string): Promise<void>
}
