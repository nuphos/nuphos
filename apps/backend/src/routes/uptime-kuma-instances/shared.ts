import { z } from 'zod'

import { withoutUrlSecrets } from '@/lib/byos/redact-url'
import { decryptUptimeKumaSecret, encryptUptimeKumaSecret } from '@/lib/byos/secrets'
import {
  UptimeKumaApiError,
  blockedUptimeKumaHostReason,
  normalizeUptimeKumaBaseUrl,
} from '@/lib/byos/uptime-kuma'
import { AppError } from '@/lib/errors'
import { canRequestUseBinding } from '@/middleware/auth'

import type { UptimeKumaAuthHandle } from '@/lib/byos/uptime-kuma'
import type { UptimeKumaInstanceBinding } from '@/models'
import type { Context } from 'hono'

export const baseUrlSchema = z
  .string()
  .trim()
  .url()
  .transform(normalizeUptimeKumaBaseUrl)
  .superRefine((value, ctx) => {
    const reason = blockedUptimeKumaHostReason(value)

    if (reason) ctx.addIssue({ code: z.ZodIssueCode.custom, message: reason })
  })

/**
 * An instance as a list shows it. An agent conversation reads `baseUrl`
 * without the user info, query or fragment a token may sit in.
 */
export function publicView(binding: UptimeKumaInstanceBinding, c?: Context) {
  const conversation = Boolean(
    (c?.var as { conversationAgent?: unknown } | undefined)?.conversationAgent,
  )

  return {
    id: binding.id.toHexString(),
    label: binding.label,
    baseUrl: conversation ? withoutUrlSecrets(binding.baseUrl) : binding.baseUrl,
    username: binding.username ?? null,
    authType: binding.encryptedAuthToken ? 'token' : 'password',
    createdAt: binding.createdAt,
  }
}

// Shared by the list GET and the aggregated /connectors endpoint — unlike most
// connector lists, Uptime Kuma lists only the instances the request may use.
export function uptimeKumaInstancesView(
  bindings: UptimeKumaInstanceBinding[] | undefined,
  c: Context,
) {
  return (bindings ?? [])
    .filter((binding) => canRequestUseBinding(c, binding.access))
    .map((binding) => publicView(binding, c))
}

export function uptimeKumaError(err: unknown, fallback: string): AppError {
  if (err instanceof UptimeKumaApiError) {
    if (err.status === 401 || err.status === 403) {
      return new AppError(400, 'invalid_uptime_kuma_credentials', err.message)
    }
    if (err.status === 404) return new AppError(404, 'monitor_not_found', err.message)

    return new AppError(502, 'uptime_kuma_api_error', err.message)
  }

  return new AppError(502, 'uptime_kuma_api_error', err instanceof Error ? err.message : fallback)
}

export function encryptUptimeKumaSecretOrUnavailable(secret: string) {
  try {
    return encryptUptimeKumaSecret(secret)
  } catch (err) {
    throw new AppError(
      503,
      'credential_key_unavailable',
      err instanceof Error ? err.message : 'Uptime Kuma credential encryption key is unavailable',
    )
  }
}

export function handleFromBinding(binding: UptimeKumaInstanceBinding): UptimeKumaAuthHandle {
  return {
    baseUrl: binding.baseUrl,
    ...(binding.encryptedAuthToken
      ? { authToken: decryptUptimeKumaSecret(binding.encryptedAuthToken) }
      : {}),
    ...(binding.username ? { username: binding.username } : {}),
    ...(binding.encryptedPassword
      ? { password: decryptUptimeKumaSecret(binding.encryptedPassword) }
      : {}),
  }
}

export function monitorIdParam(raw: string): number {
  const id = Number(raw)

  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new AppError(400, 'invalid_monitor_id', 'monitorId must be a positive integer')
  }

  return id
}
