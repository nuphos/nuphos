import { z } from 'zod'

import { figmaCommentId, figmaFileKey, figmaSingleNodeId } from './figma-read-tools'

const message = z.string().min(1).max(10_000)
const devResourceId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u)
const devResourceName = z.string().trim().min(1).max(256)

const clientMeta = z.union([
  z.object({ x: z.number(), y: z.number() }).strict(),
  z
    .object({
      node_id: figmaSingleNodeId,
      node_offset: z.object({ x: z.number(), y: z.number() }).strict(),
    })
    .strict(),
])

const PRIVATE_IPV4_RANGES: readonly ((a: number, b: number) => boolean)[] = [
  (a) => a === 0 || a === 10 || a === 127,
  (a, b) => a === 169 && b === 254,
  (a, b) => a === 172 && b >= 16 && b <= 31,
  (a, b) => a === 192 && b === 168,
  (a, b) => a === 100 && b >= 64 && b <= 127,
]

function isPrivateHost(host: string): boolean {
  if (!host || host === 'localhost' || host === '::1') return true
  if (host.endsWith('.local') || host.endsWith('.internal')) return true
  if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host)

  if (!ipv4) return false
  const a = Number(ipv4[1])
  const b = Number(ipv4[2])

  return PRIVATE_IPV4_RANGES.some((match) => match(a, b))
}

function isPublicHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)

    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/gu, '')

    return !isPrivateHost(host)
  } catch {
    return false
  }
}

const publicHttpsUrl = z.string().max(2048).refine(isPublicHttpsUrl)

// Comments, reactions and Dev Mode resources. Webhooks, variable mutations,
// activity logs, payments and SCIM endpoints remain excluded.
export const FIGMA_WRITE_TOOL_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  FIGMA_ADD_A_COMMENT_TO_A_FILE: z
    .object({
      file_key: figmaFileKey,
      message,
      comment_id: figmaCommentId.optional(),
      client_meta: clientMeta.optional(),
    })
    .strict(),
  FIGMA_DELETE_A_COMMENT: z.object({ file_key: figmaFileKey, comment_id: figmaCommentId }).strict(),
  FIGMA_ADD_A_REACTION_TO_A_COMMENT: z
    .object({
      file_key: figmaFileKey,
      comment_id: figmaCommentId,
      emoji: z.string().regex(/^(?::[a-z0-9_+-]{1,40}:){1,3}$/u),
    })
    .strict(),
  FIGMA_DELETE_A_REACTION: z
    .object({
      file_key: figmaFileKey,
      comment_id: figmaCommentId,
      emoji: z.string().min(1).max(16),
    })
    .strict(),
  FIGMA_CREATE_DEV_RESOURCES: z
    .object({
      dev_resources: z
        .array(
          z
            .object({
              file_key: figmaFileKey,
              node_id: figmaSingleNodeId,
              name: devResourceName,
              url: publicHttpsUrl,
            })
            .strict(),
        )
        .min(1)
        .max(50),
    })
    .strict(),
  FIGMA_UPDATE_DEV_RESOURCES: z
    .object({
      dev_resources: z
        .array(
          z
            .object({
              id: devResourceId,
              name: devResourceName.optional(),
              url: publicHttpsUrl.optional(),
            })
            .strict()
            .refine((item) => item.name !== undefined || item.url !== undefined),
        )
        .min(1)
        .max(50),
    })
    .strict(),
  FIGMA_DELETE_DEV_RESOURCE: z
    .object({ file_key: figmaFileKey, dev_resource_id: devResourceId })
    .strict(),
}
