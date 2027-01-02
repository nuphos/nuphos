import { describe, expect, test } from 'bun:test'

import { toolModuleFromAiSdkTools } from './ai-sdk-adapter'
import { manageConnectorInput, manageConnectorTool } from './manage-connector'

import type { McpToolDeclaration } from '@/lib/mcp/remote-declaration'

// Run with: cd apps/backend && bun test src/lib/claude-code-preview/preview-tools/manage-connector.test.ts

const ctx = {
  userId: 'actor',
  conversationOwnerUserId: 'owner',
  teamId: 'team',
  sessionId: 'session',
  locale: 'en',
}
const scope = { teamId: 'team', sessionId: 'session', userId: 'owner' }
const HANDLE = `nuphos-sealed:${'a'.repeat(32)}`

function harness(
  options: { role?: string; approved?: boolean; result?: unknown; fullAccess?: boolean } = {},
) {
  const requests: unknown[][] = []
  const asked: { sessionId: string; userId: string; request: Record<string, unknown> }[] = []
  const approvals: unknown[][] = []
  const sealed = new Map([[HANDLE, 'token-one']])
  const taken: unknown[][] = []
  const tool = manageConnectorTool(ctx, {
    role: async () => options.role ?? 'ADMINISTRATOR',
    // Asked for the owner's switch and the sender's own, as turnFullAccess reads them.
    bypass: async (_sessionId, ownerId, senderId) =>
      ownerId === 'owner' && senderId === 'actor' && options.fullAccess === true,
    request: async (...args) => {
      requests.push(args)
      if (args[2] === 'GET')
        return {
          mcpServers: [{ id: 'srv-1', name: 'Docs MCP' }],
          installations: [{ id: 'b-1', installationId: 42, accountLogin: 'example-org' }],
        }

      return (options.result ?? { id: 'srv-1' }) as Record<string, unknown>
    },
    ask: async (sessionId, userId, request) => {
      asked.push({ sessionId, userId, request })
    },
    approved: async (...args) => {
      approvals.push(args)

      return options.approved ?? false
    },
    secret: async (...args) => {
      taken.push(args)
      const value = sealed.get(args[1]) ?? null

      sealed.delete(args[1])

      return value
    },
  })
  const run = (input: Record<string, unknown>) =>
    tool.execute(manageConnectorInput.parse({ label: 'Manage', ...input }), {
      toolCallId: 'call',
      messages: [],
    } as never) as unknown as Promise<Record<string, unknown>>

  return { run, requests, asked, approvals, taken }
}

const writes = (requests: unknown[][]) => requests.filter((call) => call[2] !== 'GET')

describe('manage_connector', () => {
  test('a member who is not an Admin gets a 403 before any card or request', async () => {
    const { run, requests, asked } = harness({ role: 'MEMBER' })

    await expect(run({ action: 'delete', kind: 'mcp-servers', id: 'srv-1' })).rejects.toMatchObject(
      { status: 403, code: 'forbidden' },
    )
    expect(asked).toEqual([])
    expect(requests).toEqual([])
  })

  test('creates a cloud connector with the same validation as create_connector', async () => {
    const { run, requests } = harness()
    const roleArn = 'arn:aws:iam::123456789012:role/Nuphos'

    expect(await run({ action: 'create', kind: 'aws', fields: { roleArn } })).toMatchObject({
      status: 'saved',
      kind: 'aws',
    })
    expect(requests).toEqual([
      [{ userId: 'actor', teamId: 'team' }, 'aws', 'POST', undefined, { roleArn }],
    ])

    for (const fields of [
      { roleArn: 'invalid' },
      { roleArn, secretAccessKey: 'not-a-real-secret' },
      { roleArn, purpose: 'permission-admin' },
    ])
      await expect(run({ action: 'create', kind: 'aws', fields })).rejects.toMatchObject({
        status: 400,
      })
    await expect(
      run({ action: 'update', kind: 'aws', id: 'role', fields: { roleArn } }),
    ).rejects.toThrow("can't be edited")
    expect(requests).toHaveLength(1)
  })

  test('checks id and fields against the action', async () => {
    const { run, requests } = harness()

    for (const input of [
      { action: 'create', kind: 'mcp-servers', id: 'srv-1', fields: { name: 'x' } },
      { action: 'create', kind: 'mcp-servers' },
      { action: 'update', kind: 'mcp-servers', fields: { name: 'x' } },
      { action: 'update', kind: 'mcp-servers', id: 'srv-1' },
      { action: 'delete', kind: 'mcp-servers' },
      { action: 'delete', kind: 'mcp-servers', id: 'srv-1', fields: {} },
    ])
      await expect(run(input)).rejects.toMatchObject({ status: 400, code: 'invalid_request' })
    expect(requests).toEqual([])
    expect(() =>
      manageConnectorInput.parse({ label: 'x', action: 'replace', kind: 'aws' }),
    ).toThrow()
    expect(() =>
      manageConnectorInput.parse({ label: 'x', action: 'delete', kind: 'slack' }),
    ).toThrow()
  })

  test('refuses a raw secret, a URL that carries one, and a handle outside a secret slot', async () => {
    const { run, requests } = harness()

    for (const fields of [
      { name: 'Docs', url: 'https://mcp.example.com', headers: [{ name: 'X', value: 'raw' }] },
      { name: 'Docs', url: 'https://mcp.example.com/mcp?token=raw' },
      { name: 'Docs', url: 'https://user:raw@mcp.example.com/mcp' },
      { name: HANDLE, url: 'https://mcp.example.com' },
      { name: 'Docs', url: 'https://mcp.example.com', headers: [{ name: HANDLE, value: HANDLE }] },
      // A sealed URL would hide from the card the host the headers go to.
      { name: 'Docs', url: HANDLE, headers: [{ name: 'Authorization', value: HANDLE }] },
    ])
      await expect(run({ action: 'create', kind: 'mcp-servers', fields })).rejects.toMatchObject({
        status: 400,
      })
    await expect(
      run({ action: 'update', kind: 'uptime-kuma', id: 'kuma-1', fields: { baseUrl: HANDLE } }),
    ).rejects.toThrow('sealed handle can only go')
    for (const baseUrl of ['https://kuma.example.com/?token=raw', 'https://kuma.example.com/#raw'])
      await expect(
        run({ action: 'update', kind: 'uptime-kuma', id: 'kuma-1', fields: { baseUrl } }),
      ).rejects.toThrow('user info, a query or a fragment')
    await expect(
      run({
        action: 'create',
        kind: 'betterstack',
        fields: { label: 'BS', uptimeApiToken: 'raw' },
      }),
    ).rejects.toThrow('sealed handle')
    expect(requests).toEqual([])
  })

  test('a create that spends a handle shows an Admin its URL, then swaps each handle once', async () => {
    const { run, requests, taken, asked } = harness({
      approved: true,
      result: {
        id: 'srv-2',
        url: 'https://user:pass@mcp.example.com/mcp?key=k',
        headers: ['Authorization'],
      },
    })
    const fields = {
      name: 'Docs',
      url: 'https://mcp.example.com/mcp',
      headers: [{ name: 'Authorization', value: HANDLE }],
    }
    const card = await run({ action: 'create', kind: 'mcp-servers', fields })

    expect(card).toMatchObject({ status: 'confirmation_required' })
    expect(writes(requests)).toEqual([])
    expect(taken).toEqual([])
    expect(asked[0]!.request.question).toBe('Add a mcp-servers connector “Docs”?')
    expect(String(asked[0]!.request.body)).toContain('`url`: "https://mcp.example.com/mcp"')
    expect(String(asked[0]!.request.body)).toContain('`headers`: a new secret value')
    expect(String(asked[0]!.request.body)).not.toContain(HANDLE)

    const result = await run({
      action: 'create',
      kind: 'mcp-servers',
      fields,
      confirm: card.requestId,
    })

    expect(taken).toEqual([[scope, HANDLE]])
    expect(writes(requests)).toEqual([
      [
        { userId: 'actor', teamId: 'team' },
        'mcp-servers',
        'POST',
        undefined,
        {
          name: 'Docs',
          url: 'https://mcp.example.com/mcp',
          headers: [{ name: 'Authorization', value: 'token-one' }],
        },
      ],
    ])
    // The arguments the transcript keeps still hold only handles.
    expect(fields.headers[0]!.value).toBe(HANDLE)
    expect(result).toEqual({
      status: 'saved',
      kind: 'mcp-servers',
      connector: { id: 'srv-2', url: 'https://mcp.example.com/mcp', headers: ['Authorization'] },
    })

    await run({
      action: 'create',
      kind: 'mcp-servers',
      fields: { name: 'Plain', url: 'https://a.example.com/mcp' },
    })
    expect(asked).toHaveLength(1)
    expect(writes(requests)[1]![4]).toEqual({ name: 'Plain', url: 'https://a.example.com/mcp' })
  })

  test('a create that shares the connector asks an Admin first', async () => {
    const { run, requests, asked } = harness()
    const share = { mode: 'team' }

    for (const kind of ['betterstack', 'uptime-kuma'])
      expect(
        await run({ action: 'create', kind, fields: { label: 'Shared', share } }),
      ).toMatchObject({ status: 'confirmation_required' })
    expect(asked).toHaveLength(2)
    expect(String(asked[1]!.request.body)).toContain('`share`: {"mode":"team"}')
    await run({ action: 'update', kind: 'uptime-kuma', id: 'kuma-1', fields: { share } })
    expect(asked).toHaveLength(3)
    expect(writes(requests)).toEqual([])
  })

  test('a token connector takes its key as a handle, after an Admin sees where it goes', async () => {
    const { run, requests, asked, taken } = harness({ approved: true })

    for (const [kind, fields] of [
      ['linode', { label: 'Ops', token: 'raw' }],
      ['secureframe', { label: 'SF', apiKey: HANDLE, apiSecret: 'raw' }],
      ['grafana', { name: 'G', grafanaUrl: HANDLE, saToken: HANDLE }],
      [
        'grafana',
        { name: 'G', grafanaUrl: 'https://grafana.example.com/?auth=raw', saToken: HANDLE },
      ],
      ['sonarqube', { label: 'SQ', baseUrl: 'https://u:raw@sonar.example.com', token: HANDLE }],
    ] as const)
      await expect(run({ action: 'create', kind, fields })).rejects.toMatchObject({ status: 400 })

    const fields = { name: 'Grafana', grafanaUrl: 'https://grafana.example.com', saToken: HANDLE }
    const card = await run({ action: 'create', kind: 'grafana', fields })
    const body = String(asked[0]!.request.body)

    expect(card).toMatchObject({ status: 'confirmation_required' })
    expect(asked[0]!.request.question).toBe('Add a grafana connector “Grafana”?')
    expect(body).toContain('`grafanaUrl`: "https://grafana.example.com"')
    expect(body).toContain('`saToken`: a new secret value')
    expect(body).not.toContain(HANDLE)
    expect(writes(requests)).toEqual([])

    await run({ action: 'create', kind: 'grafana', fields, confirm: card.requestId })
    expect(taken).toEqual([[scope, HANDLE]])
    expect(writes(requests)).toEqual([
      [
        { userId: 'actor', teamId: 'team' },
        'grafana',
        'POST',
        undefined,
        { name: 'Grafana', grafanaUrl: 'https://grafana.example.com', saToken: 'token-one' },
      ],
    ])

    await run({ action: 'create', kind: 'hetzner', fields: { token: HANDLE } })
    expect(asked[1]!.request.question).toBe('Add a hetzner connector?')
    expect(String(asked[1]!.request.body)).toContain("hetzner's own API")
  })

  test('a kind added by a sign-in can only be deleted, and one without Edit is replaced', async () => {
    const { run, requests, asked } = harness()

    for (const input of [
      { action: 'create', kind: 'github', fields: { installationId: 42 } },
      { action: 'create', kind: 'onprem', fields: { label: 'Lab' } },
      { action: 'update', kind: 'linear', id: 'b-1', fields: { label: 'x' } },
    ])
      await expect(run(input)).rejects.toThrow('in the Nuphos app, with a sign-in')
    await expect(
      run({ action: 'update', kind: 'linode', id: 'acc-1', fields: { label: 'x' } }),
    ).rejects.toThrow("can't be edited: delete it and create it again")
    expect(requests).toEqual([])

    expect(await run({ action: 'delete', kind: 'github', id: '42' })).toMatchObject({
      status: 'confirmation_required',
    })
    expect(asked[0]!.request.question).toBe('Delete the github connector “example-org”?')
    expect(writes(requests)).toEqual([])
  })

  test('a spent handle fails without a request', async () => {
    const { run, requests } = harness({ approved: true })
    const input = {
      action: 'create',
      kind: 'betterstack',
      fields: { label: 'BS', uptimeApiToken: HANDLE },
      confirm: 'nuphos-approved',
    }

    await run(input)
    await expect(run(input)).rejects.toMatchObject({
      code: 'sealed_secret_unavailable',
    })
    expect(writes(requests)).toHaveLength(1)
  })

  test('null clears a secret slot and a non-sensitive update runs with no card', async () => {
    const { run, requests, asked } = harness()

    await run({ action: 'update', kind: 'mcp-servers', id: 'srv-1', fields: { name: 'Renamed' } })
    expect(asked).toEqual([])
    expect(writes(requests)).toEqual([
      [{ userId: 'actor', teamId: 'team' }, 'mcp-servers', 'PATCH', 'srv-1', { name: 'Renamed' }],
    ])
    expect(
      await run({
        action: 'create',
        kind: 'betterstack',
        fields: { label: 'BS', telemetryApiToken: null },
      }),
    ).toMatchObject({ status: 'saved' })
  })

  test('a delete asks an Admin on a server-written card naming the connector', async () => {
    const { run, requests, asked, approvals } = harness()
    const result = await run({ action: 'delete', kind: 'mcp-servers', id: 'srv-1' })

    expect(result).toMatchObject({ status: 'confirmation_required' })
    expect(writes(requests)).toEqual([])
    expect(approvals).toEqual([])
    expect(asked).toHaveLength(1)
    const [{ sessionId, userId, request }] = asked as [(typeof asked)[number]]

    expect({ sessionId, userId }).toEqual({ sessionId: 'session', userId: 'owner' })
    expect(request).toMatchObject({
      id: result.requestId,
      category: 'approval',
      question: 'Delete the mcp-servers connector “Docs MCP”?',
      options: ['Approve', 'Cancel'],
    })
    expect(request.connectorChange).toMatch(/^[0-9a-f]{64}$/)
    expect(String(request.body)).toContain('srv-1')
  })

  test('a card names a connector only by a label its own list gives it', async () => {
    const { run, asked } = harness()

    // `srv-1` has no `_id` or `accountId`: none of its missing fields may match the id "undefined".
    await run({ action: 'delete', kind: 'mcp-servers', id: 'undefined' })
    await run({ action: 'delete', kind: 'mcp-servers', id: 'srv-9' })

    expect(asked.map(({ request }) => request.question)).toEqual([
      'Delete the mcp-servers connector?',
      'Delete the mcp-servers connector?',
    ])
    expect(String(asked[1]!.request.body)).toContain('(id `srv-9`)')
  })

  test('runs an approved change once, and only with the approved arguments', async () => {
    const approvedRun = harness({ approved: true })
    const first = await approvedRun.run({ action: 'delete', kind: 'mcp-servers', id: 'srv-1' })
    const change = approvedRun.asked[0]!.request.connectorChange

    expect(
      await approvedRun.run({
        label: 'Another label',
        action: 'delete',
        kind: 'mcp-servers',
        id: 'srv-1',
        confirm: first.requestId,
      }),
    ).toEqual({ status: 'deleted', kind: 'mcp-servers', connector: { id: 'srv-1' } })
    expect(approvedRun.approvals).toEqual([[scope, first.requestId, change]])
    expect(writes(approvedRun.requests)).toEqual([
      [{ userId: 'actor', teamId: 'team' }, 'mcp-servers', 'DELETE', 'srv-1', undefined],
    ])

    const denied = harness({ approved: false })

    await expect(
      denied.run({ action: 'delete', kind: 'mcp-servers', id: 'srv-2', confirm: 'nuphos-x' }),
    ).rejects.toMatchObject({ status: 403, code: 'connector_change_not_approved' })
    expect(denied.approvals[0]![2]).not.toBe(change)
    expect(writes(denied.requests)).toEqual([])
  })

  test('an update of a URL or secret asks first, shows the URL and never the secret', async () => {
    const { run, asked, requests } = harness()

    await run({
      action: 'update',
      kind: 'uptime-kuma',
      id: 'kuma-1',
      fields: { baseUrl: 'https://kuma.example.com', password: HANDLE },
    })
    expect(writes(requests)).toEqual([])
    const body = String(asked[0]!.request.body)

    expect(asked[0]!.request.question).toBe('Change the uptime-kuma connector?')
    expect(body).toContain('(id `kuma-1`)')
    expect(body).toContain('`baseUrl`: "https://kuma.example.com"')
    expect(body).toContain('`password`: a new secret value')
    expect(body).not.toContain(HANDLE)
  })

  test('redacts secret fields and URL credentials in what it returns', async () => {
    const { run } = harness({
      result: {
        integration: {
          id: 'bs-1',
          uptimeApiToken: 'secret-a',
          prometheusWebhookUrl: 'https://hooks.example.com/x?token=t',
          label: 'BS',
          token: 'secret-b',
          apiKey: 'secret-c',
        },
      },
    })

    expect(
      await run({
        action: 'create',
        kind: 'betterstack',
        fields: { label: 'BS', telemetryApiToken: null },
      }),
    ).toEqual({
      status: 'saved',
      kind: 'betterstack',
      connector: {
        integration: {
          id: 'bs-1',
          uptimeApiToken: '[redacted]',
          prometheusWebhookUrl: '[redacted]',
          label: 'BS',
          token: '[redacted]',
          apiKey: '[redacted]',
        },
      },
    })
  })

  test('under Full Access a change that needs a card runs at once, for Admins only', async () => {
    const admin = harness({ fullAccess: true })
    const input = { action: 'delete', kind: 'mcp-servers', id: 'srv-1' }

    expect(await admin.run(input)).toMatchObject({ status: 'deleted' })
    expect(admin.asked).toEqual([])
    await expect(harness({ fullAccess: true, role: 'MEMBER' }).run(input)).rejects.toMatchObject({
      status: 403,
    })
  })

  test('declares under 2 KB', () => {
    const module = toolModuleFromAiSdkTools({ manage_connector: manageConnectorTool(ctx) })

    const declared = (module.definitions as McpToolDeclaration[]).map(
      ({ name, description, inputSchema }) => ({ name, description, inputSchema }),
    )

    expect(Buffer.byteLength(JSON.stringify(declared))).toBeLessThan(2 * 1024)
  })
})
