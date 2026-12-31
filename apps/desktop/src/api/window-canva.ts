import type { CanvaBindResult, CanvaIntegration } from '../types/canva.ts'

export type WindowCanvaApi = {
  atlasListCanvaIntegrations(teamId: string): Promise<CanvaIntegration[]>
  atlasStartCanvaOAuth(teamId: string): Promise<CanvaBindResult>
  atlasCancelCanvaOAuth(teamId: string): Promise<void>
  atlasUnbindCanvaIntegration(teamId: string, integrationId: string): Promise<void>
}
