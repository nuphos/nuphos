import type { BindingShare } from '../lib/bindingShare.ts'
import type { MonidIntegration } from '../types/app-misc.ts'

export type WindowMonidApi = {
  atlasListMonidIntegrations(teamId: string): Promise<MonidIntegration[]>
  atlasBindMonidIntegration(
    teamId: string,
    label: string,
    vaultItemName: string,
    share?: BindingShare,
  ): Promise<MonidIntegration>
  atlasUnbindMonidIntegration(teamId: string, integrationId: string): Promise<void>
}
