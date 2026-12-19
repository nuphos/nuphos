import { BlockList, isIP } from 'node:net'

import { z } from 'zod'

import { figmaCommentId, figmaFileKey, figmaSingleNodeId } from './figma-read-tools'

// Figma documents no length limit for a comment. This is a sanity bound, so a
// runaway generation cannot post a megabyte into someone else's file.
const message = z.string().min(1).max(10_000)
const devResourceId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u)
const devResourceName = z.string().trim().min(1).max(256)

// Where the pin lands. Figma also takes region variants; only the two point
// shapes are forwarded, which is all that anchoring a comment to a frame needs.
const clientMeta = z.union([
  z.object({ x: z.number(), y: z.number() }).strict(),
  z
    .object({
      node_id: figmaSingleNodeId,
      node_offset: z.object({ x: z.number(), y: z.number() }).strict(),
    })
    .strict(),
])

const PRIVATE_IPS = new BlockList()

PRIVATE_IPS.addSubnet('0.0.0.0', 8, 'ipv4')
PRIVATE_IPS.addSubnet('10.0.0.0', 8, 'ipv4')
PRIVATE_IPS.addSubnet('100.64.0.0', 10, 'ipv4')
PRIVATE_IPS.addSubnet('127.0.0.0', 8, 'ipv4')
PRIVATE_IPS.addSubnet('169.254.0.0', 16, 'ipv4')
PRIVATE_IPS.addSubnet('172.16.0.0', 12, 'ipv4')
PRIVATE_IPS.addSubnet('192.0.0.0', 24, 'ipv4')
PRIVATE_IPS.addSubnet('192.168.0.0', 16, 'ipv4')
PRIVATE_IPS.addSubnet('198.18.0.0', 15, 'ipv4')
PRIVATE_IPS.addAddress('::', 'ipv6')
PRIVATE_IPS.addAddress('::1', 'ipv6')
PRIVATE_IPS.addSubnet('fc00::', 7, 'ipv6')
PRIVATE_IPS.addSubnet('fe80::', 10, 'ipv6')

function isPublicHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)

    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/gu, '')

    if (!host) return false
    const ipVersion = isIP(host)

    if (ipVersion) return !PRIVATE_IPS.check(host, ipVersion === 4 ? 'ipv4' : 'ipv6')
    let name = host

    while (name.endsWith('.')) name = name.slice(0, -1)

    return Boolean(
      name && name !== 'localhost' && !name.endsWith('.local') && !name.endsWith('.internal'),
    )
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
