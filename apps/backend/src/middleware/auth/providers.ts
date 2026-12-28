import { ObjectId } from 'mongodb'

import { canSeeBinding, isPrivateAccess } from '@/lib/byos/access'
import { visibleZeaburBindings } from '@/lib/byos/zeabur-provider-view'
import {
  findGrafanaInstance,
  findGithubInstallation,
  findGitlabBinding,
  findCloudflareAccount,
  listZeaburProviderBindings,
} from '@/lib/byos/account'
import { grafanaBindingToken } from '@/lib/byos/secrets'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { canRequestUseBinding, requireBindingMemberAccess } from '@/middleware/auth/binding-access'

import type {
  CloudflareAccountVariables,
  GithubInstallationVariables,
  GitlabBindingVariables,
  GrafanaInstanceVariables,
  ZeaburProviderVariables,
} from '@/middleware/auth/types'
import type { MiddlewareHandler } from 'hono'

export function requireGrafanaInstance(): MiddlewareHandler<{
  Variables: GrafanaInstanceVariables
}> {
  return async (c, next) => {
    const instanceIdParam = c.req.param('instanceId')

    if (!instanceIdParam || !ObjectId.isValid(instanceIdParam)) {
      throw new AppError(400, 'invalid_id', `Invalid instanceId: ${String(instanceIdParam)}`)
    }
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const binding = await findGrafanaInstance(teamId, new ObjectId(instanceIdParam))

    if (!binding || !canSeeBinding(binding.access, c.get('userId'))) {
      throw new AppError(
        404,
        'grafana_instance_not_bound',
        `Grafana instance ${instanceIdParam} is not bound to this team`,
      )
    }
    c.set('grafanaInstanceId', instanceIdParam)
    c.set('grafanaUrl', binding.grafanaUrl)
    c.set('grafanaSaToken', grafanaBindingToken(binding))
    c.set('grafanaName', binding.name)
    c.set('grafanaAccess', binding.access)
    await next()
  }
}

export function requireGithubInstallation(): MiddlewareHandler<{
  Variables: GithubInstallationVariables
}> {
  return async (c, next) => {
    const param = c.req.param('installationId')

    if (!param || !/^\d+$/.test(param)) {
      throw new AppError(400, 'invalid_id', `Invalid installationId: ${String(param)}`)
    }
    const installationId = Number(param)

    if (!Number.isSafeInteger(installationId) || installationId <= 0) {
      throw new AppError(400, 'invalid_id', `Invalid installationId: ${param}`)
    }
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const binding = await findGithubInstallation(teamId, installationId)

    if (!binding || !canSeeBinding(binding.access, c.get('userId'))) {
      throw new AppError(
        404,
        'github_installation_not_bound',
        `GitHub installation ${String(installationId)} is not bound to this team`,
      )
    }
    c.set('githubInstallationId', installationId)
    c.set('githubAccountLogin', binding.accountLogin)
    c.set('githubAccountType', binding.accountType)
    c.set('githubBinding', binding)
    await next()
  }
}

export function requireGitlabBinding(): MiddlewareHandler<{
  Variables: GitlabBindingVariables
}> {
  return async (c, next) => {
    const param = c.req.param('bindingId')

    if (!param || !ObjectId.isValid(param)) {
      throw new AppError(400, 'invalid_id', `Invalid bindingId: ${String(param)}`)
    }
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const binding = await findGitlabBinding(teamId, new ObjectId(param))

    if (!binding || !canSeeBinding(binding.access, c.get('userId'))) {
      throw new AppError(
        404,
        'gitlab_binding_not_bound',
        `GitLab binding ${param} is not bound to this team`,
      )
    }
    c.set('gitlabBindingId', param)
    c.set('gitlabBinding', binding)
    await next()
  }
}

export function requireZeaburProvider(): MiddlewareHandler<{
  Variables: ZeaburProviderVariables
}> {
  return async (c, next) => {
    const zeaburId = c.req.param('zeaburId')?.trim()

    if (!zeaburId) {
      throw new AppError(400, 'invalid_zeabur_id', 'zeaburId is required')
    }
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const bindings = visibleZeaburBindings(
      await listZeaburProviderBindings(teamId),
      zeaburId,
      c.get('userId'),
    )
    // Several tokens can reach one identity; take one this request may use.
    const binding = bindings.find((item) => canRequestUseBinding(c, item.access)) ?? bindings[0]
    const identity = binding?.identities?.find((item) => item.zeaburId === zeaburId)

    if (!binding || !identity) {
      throw new AppError(
        404,
        'zeabur_identity_not_bound',
        `Zeabur identity ${zeaburId} is not bound to this team`,
      )
    }
    // A shared connection's role rule is applied by the route itself.
    if (isPrivateAccess(binding.access) && !canRequestUseBinding(c, binding.access)) {
      throw new AppError(
        403,
        'zeabur_provider_access_denied',
        'You are not allowed to use this Zeabur connection',
      )
    }
    c.set('zeaburId', zeaburId)
    c.set('zeaburKind', identity.kind)
    c.set('zeaburName', identity.name)
    c.set('zeaburEncryptedToken', binding.encryptedToken)
    await next()
  }
}

export function requireCloudflareAccount(): MiddlewareHandler<{
  Variables: CloudflareAccountVariables
}> {
  return async (c, next) => {
    const accountId = c.req.param('accountId')

    if (!accountId || !/^[a-f0-9]{32}$/i.test(accountId)) {
      throw new AppError(
        400,
        'invalid_account_id',
        'accountId must be a 32-character Cloudflare account ID',
      )
    }
    const normalizedAccountId = accountId.toLowerCase()
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const binding = await findCloudflareAccount(teamId, normalizedAccountId)

    if (!binding || !canSeeBinding(binding.access, c.get('userId'))) {
      throw new AppError(
        404,
        'cloudflare_account_not_bound',
        `Cloudflare account ${normalizedAccountId} is not bound to this team`,
      )
    }
    c.set('cloudflareAccountId', normalizedAccountId)
    c.set('cloudflareAccountName', binding.accountName)
    c.set('cloudflareBinding', binding)
    c.set('cloudflareEncryptedApiKey', binding.encryptedApiKey ?? null)
    c.set('cloudflareR2S3', binding.r2S3 ?? null)
    await next()
  }
}

export const requireGithubMemberAccess = () =>
  requireBindingMemberAccess<{ Variables: GithubInstallationVariables }>(
    (c) => c.get('githubBinding').access,
    'github_installation_access_denied',
    'You are not allowed to use this GitHub installation',
  )

export const requireGitlabMemberAccess = () =>
  requireBindingMemberAccess<{ Variables: GitlabBindingVariables }>(
    (c) => c.get('gitlabBinding').access,
    'gitlab_binding_access_denied',
    'You are not allowed to use this GitLab binding',
  )

export const requireCloudflareMemberAccess = () =>
  requireBindingMemberAccess<{ Variables: CloudflareAccountVariables }>(
    (c) => c.get('cloudflareBinding').access,
    'cloudflare_account_access_denied',
    'You are not allowed to use this Cloudflare account binding',
  )

export const requireGrafanaMemberAccess = () =>
  requireBindingMemberAccess<{ Variables: GrafanaInstanceVariables }>(
    (c) => c.get('grafanaAccess'),
    'grafana_instance_access_denied',
    'You are not allowed to use this Grafana instance',
  )
