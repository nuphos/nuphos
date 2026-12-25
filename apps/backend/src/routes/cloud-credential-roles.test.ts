import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { createBinderOnlyAccess } from '@/lib/byos/access'
import { AppError, errorHandler } from '@/lib/errors'
import { useByosAccount } from '@/lib/test/doubles/byos-account'
import { useByosAws } from '@/lib/test/doubles/byos-aws'
import { useByosGcp } from '@/lib/test/doubles/byos-gcp'
import { useByosHandles } from '@/lib/test/doubles/byos-handles'
import { useByosSecrets } from '@/lib/test/doubles/byos-secrets'
import { useModels } from '@/lib/test/doubles/models'

import { aliyunAccountsRoutes } from './aliyun-accounts'
import { awsAccountsRoutes } from './aws-accounts'
import { azureAccountsRoutes } from './azure-accounts'
import { cloudflareAccountsRoutes } from './cloudflare-accounts'
import { gcpProjectsRoutes } from './gcp-projects'
import { hetznerAccountsRoutes } from './hetzner-accounts'
import { huaweiAccountsRoutes } from './huawei-accounts'
import { linodeAccountsRoutes } from './linode-accounts'
import { tencentAccountsRoutes } from './tencent-accounts'
import { volcengineAccountsRoutes } from './volcengine-accounts'

import type { NuphosTeamRole } from '@/lib/identity'
import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

// Handing out a cloud credential or a kubeconfig takes an editor or an
// administrator. The caller here owns the binding personally, so the member
// check lets every role through and only the role check can refuse.

const USER = 'user-1'
const id = new ObjectId()
const hex = id.toHexString()
const binding = {
  id,
  access: createBinderOnlyAccess(USER),
  purpose: 'operational',
  encryptedApiKey: 'x',
}
const found = () => Promise.resolve(binding as never)
const foundList = () => Promise.resolve([binding] as never)

/** Stands in for the first provider call each handler makes. */
const reached = (): never => {
  throw new AppError(409, 'handler_reached', 'The request reached the handler')
}

useByosAccount({
  findCloudflareAccount: found,
  findHetznerAccount: found,
  findLinodeAccount: found,
  listAwsBindingsForAccount: foundList,
  listGcpBindingsForProject: foundList,
})
useModels({
  teamByosBindings: () => ({
    findOne: () =>
      Promise.resolve({
        aliyunAccounts: [binding],
        azureAccounts: [binding],
        huaweiAccounts: [binding],
        tencentAccounts: [binding],
        volcengineAccounts: [binding],
      }),
  }),
})
useByosAws({ assumeRoleAsConnector: reached, listEksClusters: reached })
useByosGcp({ impersonateSa: reached, listGkeClusters: reached })
useByosHandles({
  aliyunHandleFor: reached,
  azureHandleFor: reached,
  huaweiHandleFor: reached,
  tencentHandleFor: reached,
  volcengineHandleFor: reached,
})
useByosSecrets({
  decryptCloudflareApiKey: reached,
  decryptHetznerToken: reached,
  decryptLinodeToken: reached,
})

const routes = [
  ['AWS', awsAccountsRoutes, '/123456789012/credentials'],
  ['AWS', awsAccountsRoutes, '/123456789012/clusters/c/kubeconfig'],
  ['GCP', gcpProjectsRoutes, '/project-1/credentials'],
  ['GCP', gcpProjectsRoutes, '/project-1/clusters/c/kubeconfig'],
  ['Azure', azureAccountsRoutes, `/${hex}/credentials`],
  ['Azure', azureAccountsRoutes, `/${hex}/clusters/c/kubeconfig`],
  ['Aliyun', aliyunAccountsRoutes, `/${hex}/credentials`],
  ['Aliyun', aliyunAccountsRoutes, `/${hex}/clusters/c/kubeconfig`],
  ['Tencent', tencentAccountsRoutes, `/${hex}/credentials`],
  ['Tencent', tencentAccountsRoutes, `/${hex}/clusters/c/kubeconfig`],
  ['Volcengine', volcengineAccountsRoutes, `/${hex}/credentials`],
  ['Volcengine', volcengineAccountsRoutes, `/${hex}/clusters/c/kubeconfig`],
  ['Huawei', huaweiAccountsRoutes, `/${hex}/credentials`],
  ['Linode', linodeAccountsRoutes, `/${hex}/credentials`],
  ['Linode', linodeAccountsRoutes, `/${hex}/lke-clusters/1/kubeconfig`],
  ['Hetzner', hetznerAccountsRoutes, `/${hex}/credentials`],
  ['Cloudflare', cloudflareAccountsRoutes, `/${'a'.repeat(32)}/credentials`],
] as const

async function answer(
  router: Hono<{ Variables: TeamAuthVariables }>,
  role: NuphosTeamRole,
  method: string,
  path: string,
) {
  const root = new Hono<{ Variables: TeamAuthVariables }>()

  root.use('*', async (c, next) => {
    c.set('teamId', new ObjectId().toHexString() as VerifiedTeamId)
    c.set('userId', USER)
    c.set('teamRole', role)
    await next()
  })
  root.route('/', router)
  const response = await root.onError(errorHandler).request(path, { method })
  const body = (await response.json().catch(() => null)) as { error?: { code: string } } | null

  return { method, status: response.status, code: body?.error?.code }
}

describe.each(routes)('%s %#', (_name, router, path) => {
  // The check covers the path, so it answers before an unserved method's 404.
  test(`refuses a viewer on every method of ${path}`, async () => {
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(await answer(router, 'VIEWER', method, path)).toEqual({
        method,
        status: 403,
        code: 'forbidden',
      })
    }
  })

  test.each(['EDITOR', 'ADMINISTRATOR'] as const)(`lets an %s through to ${path}`, async (role) => {
    expect(await answer(router, role, 'GET', path)).toEqual({
      method: 'GET',
      status: 409,
      code: 'handler_reached',
    })
  })
})
