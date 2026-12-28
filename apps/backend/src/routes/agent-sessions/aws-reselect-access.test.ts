import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useAgentSessionsShared } from '@/lib/test/doubles/agent-sessions-shared'
import { useByosAccount } from '@/lib/test/doubles/byos-account'
import { useByosAws } from '@/lib/test/doubles/byos-aws'

const { accountScoped } = await import('./aws')

const ACCOUNT = '123456789012'
const teamWide = {
  id: new ObjectId(),
  roleArn: `arn:aws:iam::${ACCOUNT}:role/team`,
  access: { memberAllowList: ['*'], updatedAt: new Date(), updatedBy: 'admin' },
}
const sendersOwn = {
  id: new ObjectId(),
  roleArn: `arn:aws:iam::${ACCOUNT}:role/sender`,
  access: {
    memberAllowList: ['sender'],
    ownerUserId: 'sender',
    updatedAt: new Date(),
    updatedBy: 'sender',
  },
}

useByosAccount({ listAwsBindingsForAccount: async () => [teamWide, sendersOwn] as never })
useAgentSessionsShared({
  getAgentCredentialAccess: async () => ({ awsRoleIds: [sendersOwn.id.toHexString()] }),
})

useByosAws({
  getEksAdminAccess: async () => ({
    clusterName: 'c',
    endpoint: 'https://cluster.example.test',
    caBase64: 'Y2E=',
    adminToken: 'fixture-token',
  }),
})

function mounted(owner: string) {
  const root = new Hono()

  root.use('*', async (c, next) => {
    const ctx = c as unknown as { set: (key: string, value: unknown) => void }

    ctx.set('teamId', new ObjectId().toHexString())
    ctx.set('teamRole', 'EDITOR')
    ctx.set('userId', 'sender')
    ctx.set('agent', { userId: 'sender', sessionId: 's', conversationOwnerUserId: owner })
    ctx.set('conversationMayUseShared', true)
    await next()
  })
  root.route('/:accountId', accountScoped.mount() as never)
  root.onError(errorHandler)

  return root
}

test("a conversation cannot reach the sender's private role by leaving the role implicit", async () => {
  const response = await mounted('owner').request(`/${ACCOUNT}/credentials`)

  expect(response.status).toBe(403)
  expect(await response.json()).toMatchObject({
    error: { code: 'aws_account_agent_access_denied' },
  })
})

test('a cluster answers a kubeconfig and an exec credential on their own paths', async () => {
  const root = mounted('sender')
  const cluster = `/${ACCOUNT}/clusters/c`

  const kubeconfig = await root.request(`${cluster}/kubeconfig?region=us-east-1`)
  const credential = await root.request(`${cluster}/exec-credential?region=us-east-1`)

  expect(kubeconfig.headers.get('content-type')).toContain('application/yaml')
  expect(await kubeconfig.text()).toContain('kind: Config')
  expect(await credential.json()).toMatchObject({ kind: 'ExecCredential' })
})
