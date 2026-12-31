import type { FigmaBindResult, FigmaIntegration } from '../types/figma.ts'

export type WindowFigmaApi = {
  atlasListFigmaIntegrations(teamId: string): Promise<FigmaIntegration[]>
  atlasStartFigmaOAuth(teamId: string): Promise<FigmaBindResult>
  atlasCancelFigmaOAuth(teamId: string): Promise<void>
  atlasUnbindFigmaIntegration(teamId: string, integrationId: string): Promise<void>
}
