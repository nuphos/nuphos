import { call } from '../atlas/client.ts'
import { sealTitle } from '../vault/conversation.ts'

import { callJson, teamQuery } from './http'

export async function renameConversation(
  sessionId: string,
  title: string,
  teamId?: string,
): Promise<{ title: string }> {
  return callJson(
    'PATCH',
    `/agent/conversations/${encodeURIComponent(sessionId)}/title${teamQuery(teamId)}`,
    { title: await sealTitle(teamId, title) },
  )
}

/**
 * `avatar` is a bot-avatar name such as `05-rembrandt`; null returns to the derived one.
 * `background` is the tint it sits on (`none` clears it); left out, it stays.
 */
export async function setConversationAvatar(
  sessionId: string,
  avatar: string | null,
  teamId?: string,
  background?: string,
): Promise<{ avatar: string | null; background?: string }> {
  return callJson(
    'PATCH',
    `/agent/conversations/${encodeURIComponent(sessionId)}/avatar${teamQuery(teamId)}`,
    background ? { avatar, background } : { avatar },
  )
}

/** The owner rewrites a Bot's standing instructions; empty clears them. */
export async function setBotInstructions(
  sessionId: string,
  instructions: string,
  teamId?: string,
): Promise<{ instructions: string }> {
  return callJson(
    'PATCH',
    `/agent/conversations/${encodeURIComponent(sessionId)}/instructions${teamQuery(teamId)}`,
    { instructions },
  )
}

/** Which personality a Bot's instructions carry and, given `persona`, the instructions switched to it. Saves nothing. */
export async function resolveBotPersona(
  instructions: string,
  persona?: string,
  teamId?: string,
): Promise<{ current: string | null; instructions?: string; overBy?: Record<string, number> }> {
  return callJson('POST', `/agent/bot-persona`, { instructions, persona, teamId })
}

/** The faces this team can see and pick. */
export async function getBotFaces(teamId: string): Promise<{ faces: string[] }> {
  return callJson('GET', `/agent/bot-faces${teamQuery(teamId)}`)
}

/** Uploads an already-cropped photo as a Bot's face (the backend re-encodes it). */
export async function uploadConversationAvatar(
  sessionId: string,
  image: Uint8Array,
  teamId?: string,
): Promise<{ avatar: string }> {
  return call(
    'PUT',
    `/agent/conversations/${encodeURIComponent(sessionId)}/avatar/image${teamQuery(teamId)}`,
    image,
    { retry: false },
  )
}

export function setGroupPhoto(
  sessionId: string,
  image: Uint8Array | null,
  teamId: string,
): Promise<{ groupPhoto: string | null }> {
  const path = `/agent/conversations/${encodeURIComponent(sessionId)}/group-photo${teamQuery(teamId)}`

  return image ? call('PUT', path, image, { retry: false }) : call('DELETE', path)
}
