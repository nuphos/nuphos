import { call } from './client'

export type WhatsAppStatus = { connected: boolean; invalid: boolean }

const path = (teamId: string) => `/whatsapp?teamId=${encodeURIComponent(teamId)}`

export async function getWhatsAppStatus(teamId: string): Promise<WhatsAppStatus> {
  return await call<WhatsAppStatus>('GET', path(teamId))
}

export async function connectWhatsApp(teamId: string, apiKey: string): Promise<void> {
  await call<void>('PUT', '/whatsapp', { teamId, apiKey }, { retry: false })
}

export async function disconnectWhatsApp(teamId: string): Promise<void> {
  await call<void>('DELETE', path(teamId), undefined, { retry: false })
}
