import { randomUUID } from 'node:crypto'

import { tool } from 'ai'
import { z } from 'zod'

import { turnFullAccess } from '@/lib/agent/auto-mode/store'
import { addInputRequest } from '@/lib/agent/db/pending-decision'
import {
  checkedFields,
  fingerprint,
  needsApproval,
  redacted,
  SECRET_KEYS,
  withSecrets,
} from '@/lib/byos/connector-fields'
import {
  SEALED_PREFIX,
  takeConnectorApproval,
  takeConnectorSecret,
} from '@/lib/byos/connector-grants'
import { APPROVAL_OPTIONS } from '@/lib/agent/tools-skilled/server-options'
import { CONNECTOR_KIND_COLLECTIONS } from '@/lib/byos/connector-kinds'
import { connectorRequest } from '@/lib/byos/create-connector'
import { AppError } from '@/lib/errors'
import { getTeamMembership } from '@/lib/identity'

import { requestOwner } from './decision-requests'

import type { PreviewToolContext } from '../preview-tool-context'
import type { ConnectorKind } from '@/lib/byos/connector-kinds'

const KINDS = Object.keys(CONNECTOR_KIND_COLLECTIONS) as [ConnectorKind, ...ConnectorKind[]]

export const manageConnectorInput = z
  .object({
    label: z.string().min(1).describe('Short description of this step in the user’s language.'),
    action: z.enum(['create', 'update', 'delete']),
    kind: z.enum(KINDS),
    id: z.string().min(1).max(200).optional().describe('The connector, for update and delete.'),
    fields: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('The body of Add or Edit for this kind, as its route takes it.'),
    confirm: z
      .string()
      .max(200)
      .optional()
      .describe('The requestId of the approved card, with the same arguments otherwise.'),
  })
  .strict()

type Input = z.infer<typeof manageConnectorInput>

export const MANAGE_CONNECTOR_DESCRIPTION =
  "Create, update or delete a connector of the current team, with the Nuphos app's route and checks: team Admins only. Cloud kinds take create_connector's fields. Only betterstack, uptime-kuma and mcp-servers can be updated. Kinds added by a sign-in in the app can only be deleted. " +
  'List them first with GET /teams/<teamId>/connectors and /teams/<teamId>/mcp-servers. ' +
  'Never pass a secret: ask for each with request_user_decision, category `credential`, a `secretName` and `forConnector: true`, and pass the `nuphos-sealed:` handle its answer gives where the value goes. A handle works once, in this conversation, for 15 minutes. ' +
  'A delete, an update of a URL, header, secret or `share`, and a create with a handle or `share` return `confirmation_required` and a `requestId`, and show a team Admin a card (not with Full Access). Once approved, call again with the same arguments and `confirm: <requestId>`. An approval works once, even if that call fails.'

type Dependencies = {
  role: (userId: string, teamId: string) => Promise<string | undefined>
  request: typeof connectorRequest
  ask: typeof addInputRequest
  approved: typeof takeConnectorApproval
  secret: typeof takeConnectorSecret
  bypass: typeof turnFullAccess
}

const defaults: Dependencies = {
  role: async (userId, teamId) => (await getTeamMembership(userId, teamId))?.role,
  request: connectorRequest,
  ask: addInputRequest,
  approved: takeConnectorApproval,
  secret: takeConnectorSecret,
  bypass: turnFullAccess,
}

export function manageConnectorTool(ctx: PreviewToolContext, dependencies = defaults) {
  return tool({
    description: MANAGE_CONNECTOR_DESCRIPTION,
    inputSchema: manageConnectorInput,
    execute: async (input) => {
      const { action, kind, id, confirm } = input
      const fields = checkedFields(input)
      const actor = { userId: ctx.userId, teamId: ctx.teamId }
      const scope = { teamId: ctx.teamId, sessionId: ctx.sessionId, userId: requestOwner(ctx) }

      // Before a card: a member who isn't an Admin would get the route's own 403 after one.
      if ((await dependencies.role(ctx.userId, ctx.teamId)) !== 'ADMINISTRATOR')
        throw new AppError(403, 'forbidden', 'Only a team Admin can manage connectors')
      if (
        needsApproval(input) &&
        !(await dependencies.bypass(ctx.sessionId, requestOwner(ctx), ctx.userId))
      ) {
        const change = fingerprint(input)

        if (!confirm) {
          const requestId = `nuphos-${randomUUID()}`

          await dependencies.ask(ctx.sessionId, requestOwner(ctx), {
            id: requestId,
            category: 'approval',
            ...(await approvalCard(dependencies.request, actor, input)),
            options: [...APPROVAL_OPTIONS],
            connectorChange: change,
            askedAt: new Date(),
          })

          return {
            status: 'confirmation_required',
            requestId,
            instruction:
              'An approval card is now open in this conversation and in Needs your input, for a team Admin to answer; point to it in one short sentence and end your turn. Once they approve, call manage_connector again with the same arguments and `confirm` set to this requestId. If they cancel, do not retry.',
          }
        }
        if (!(await dependencies.approved(scope, confirm, change)))
          throw new AppError(
            403,
            'connector_change_not_approved',
            'This change has no unspent Admin approval: it was cancelled, expired, already used, or the arguments differ from the approved ones. Call again without `confirm` to ask again.',
          )
      }

      const body = fields && (await withSecrets(dependencies.secret, scope, kind, fields))
      const result = await dependencies.request(
        actor,
        kind,
        action === 'create' ? 'POST' : action === 'update' ? 'PATCH' : 'DELETE',
        action === 'create' ? undefined : id,
        body,
      )

      return {
        status: action === 'delete' ? 'deleted' : 'saved',
        kind,
        connector: redacted(result),
      }
    },
  })
}

/** Written here, never by the agent: what an Admin approves, naming the connector. */
async function approvalCard(
  request: Dependencies['request'],
  actor: { userId: string; teamId: string },
  { action, kind, id, fields }: Input,
): Promise<{ question: string; body: string }> {
  const changes = Object.entries(fields ?? {}).map(
    ([key, value]) =>
      `- \`${key}\`: ${JSON.stringify(value).includes(SEALED_PREFIX) || SECRET_KEYS.has(key) ? 'a new secret value' : JSON.stringify(redacted(value)).slice(0, 200)}`,
  )

  if (action === 'create') {
    const name = fields?.name ?? fields?.label
    const what = typeof name === 'string' ? `a ${kind} connector “${name}”` : `a ${kind} connector`

    return {
      question: `Add ${what}?`,
      body: `The agent asks to add ${what} to this team:\n\n${changes.join('\n')}\n\nApproving adds it once. Any secret listed is sent to the URL shown, or to ${kind}'s own API when no URL is listed.`,
    }
  }

  const name = await connectorName(request, actor, kind, id ?? '')
  const what = name ? `the ${kind} connector “${name}”` : `the ${kind} connector`

  return action === 'delete'
    ? {
        question: `Delete ${what}?`,
        body: `The agent asks to remove ${what} (id \`${id}\`) from this team. Anything that uses it stops working. Approving runs the delete once; it can't be undone here, and the connector would have to be added again.`,
      }
    : {
        question: `Change ${what}?`,
        body: `The agent asks to change ${what} (id \`${id}\`):\n\n${changes.join('\n')}\n\nApproving saves this change once. The previous values can't be restored from here.`,
      }
}

/** The connector's label as its list shows it, when the list has it. */
async function connectorName(
  request: Dependencies['request'],
  actor: { userId: string; teamId: string },
  kind: ConnectorKind,
  id: string,
): Promise<string | undefined> {
  const list = await request(actor, kind, 'GET').catch(() => ({}))

  for (const items of Object.values(list)) {
    if (!Array.isArray(items)) continue
    for (const item of items as Record<string, unknown>[]) {
      const ids = [
        item.id,
        item._id,
        item.accountId,
        item.projectId,
        item.integrationId,
        item.instanceId,
        item.installationId,
        item.zeaburId,
      ]
        .filter((value) => value !== undefined && value !== null)
        .map(String)
      const name = item.label ?? item.name ?? item.accountLabel ?? item.accountLogin

      if (ids.includes(id) && typeof name === 'string') return name
    }
  }

  return undefined
}
