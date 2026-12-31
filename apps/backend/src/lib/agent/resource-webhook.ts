import { createHash } from 'node:crypto'

import { z } from 'zod'

import { getGithubAppSlug } from '@/lib/byos/github-app-auth'

import { getConversationBySessionId } from './db'
import { commitPullKeys } from './github-commit-pulls'
import { bindOpenedPull, canPush, pullHead } from './github-pull-autobind'
import { mergedAtOf } from './merged-at'
import { updateLinkedPull } from './resource-updates'
import {
  githubHealthTargets,
  githubUnattachedSuiteCommit,
  refreshLinkedPullHealth,
} from './resource-webhook-health'
import {
  linkedConversations,
  allowedResourceRecipients,
  resourceCredentialAllowed,
} from './session-resource-lookup'
import { enqueueResourceTurn } from './thread-queue'

import type { SessionResource } from './session-resources'

const pr = z.object({ number: z.number().int().positive() })
const payloadSchema = z.object({
  installation: z.object({ id: z.number().int().positive() }),
  repository: z.object({
    id: z.number().int().positive(),
    full_name: z
      .string()
      .regex(/^[\w.-]+\/[\w.-]+$/)
      .optional(),
  }),
  action: z.string().max(100).optional(),
  reason: z.string().max(100).optional(),
  sender: z.object({ type: z.string(), login: z.string() }).optional(),
  pull_request: pr
    .extend({
      state: z.string().optional(),
      merged: z.boolean().optional(),
      draft: z.boolean().optional(),
      merged_at: z.string().nullable().optional(),
      head: pullHead.optional(),
    })
    .optional(),
  issue: pr.extend({ state: z.string().optional() }).optional(),
  check_suite: z
    .object({ pull_requests: z.array(pr), status: z.string(), conclusion: z.string().nullable() })
    .optional(),
  // Commit status events carry the commit, not its PRs.
  sha: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  state: z.string().optional(),
  context: z.string().max(255).optional(),
})

type Payload = z.infer<typeof payloadSchema>

function ownEvent(body: Payload) {
  const appSlug = getGithubAppSlug()

  return appSlug !== undefined && body.sender?.login === `${appSlug}[bot]`
}

/**
 * Only route PR and issue events; ignore edits and intermediate CI churn.
 * `commitPulls` are the PRs a status or a fork's check suite names only by commit.
 */
export function githubResourceEvents(event: string, payload: unknown, commitPulls: string[] = []) {
  const parsed = payloadSchema.safeParse(payload)

  if (!parsed.success) return []
  const body = parsed.data
  const action = body.action ?? ''
  const commitNumbers = commitPulls.map((key) => Number(key.split('/').pop()))
  let numbers: number[] = []
  let actor: { login: string; repository: string } | undefined
  const summary = `GitHub ${event}.${action}${body.reason ? ' (' + body.reason + ')' : ''}.`
  // A CI event only wakes once the head's CI as a whole has settled.
  let ci = false

  if (
    event === 'check_suite' &&
    action === 'completed' &&
    body.check_suite?.status === 'completed'
  ) {
    // CI results are reported against our own pushes, so only they skip the self-event filter.
    numbers = [...body.check_suite.pull_requests.map((pull) => pull.number), ...commitNumbers]
    ci = true
  } else if (ownEvent(body)) {
    return []
  } else if (event === 'status') {
    numbers = commitNumbers
    ci = true
  } else if (
    event === 'pull_request' &&
    ['opened', 'reopened', 'closed', 'synchronize', 'ready_for_review'].includes(action)
  ) {
    if (body.pull_request) numbers = [body.pull_request.number]
  } else if (event === 'pull_request' && action === 'dequeued' && body.reason !== 'MANUAL') {
    // The merge queue kicked it out; one that merged is closed and has its own event.
    if (body.pull_request?.state === 'open') numbers = [body.pull_request.number]
  } else if (event === 'pull_request_review' && ['submitted', 'dismissed'].includes(action)) {
    if (body.pull_request && body.sender?.type === 'Bot') {
      // Review Apps (council bots, Copilot) have no repository permission to check.
      numbers = [body.pull_request.number]
    } else if (body.pull_request && body.sender && body.repository.full_name) {
      numbers = [body.pull_request.number]
      actor = { login: body.sender.login, repository: body.repository.full_name }
    }
  } else if (event === 'issues' && ['assigned', 'closed', 'reopened'].includes(action)) {
    if (body.issue) numbers = [body.issue.number]
  } else if (event === 'issue_comment' && action === 'created' && body.issue) {
    // A comment on a pull request or on an issue: only a linked one has a session to wake.
    // Bot comments stay out so bots replying to each other cannot loop a session.
    if (body.sender && body.sender.type !== 'Bot' && body.repository.full_name) {
      numbers = [body.issue.number]
      actor = { login: body.sender.login, repository: body.repository.full_name }
    }
  }

  return [...new Set(numbers)].map((number) => ({
    key: `github/${body.installation.id}/${body.repository.id}/${number}`,
    installationId: body.installation.id,
    actor,
    summary,
    ci,
  }))
}

/**
 * A finished commit status (pending is churn), ours included since a tag's health
 * follows it; `githubResourceEvents` keeps ours from waking a session.
 */
export function githubStatusCommit(event: string, payload: unknown) {
  if (event !== 'status') return null
  const parsed = payloadSchema.safeParse(payload)

  if (!parsed.success) return null
  const body = parsed.data

  if (!body.sha || !body.repository.full_name) return null
  if (!['success', 'failure', 'error'].includes(body.state ?? '')) return null

  return {
    installationId: body.installation.id,
    repositoryId: body.repository.id,
    repository: body.repository.full_name,
    sha: body.sha,
  }
}

const PULL_STATE_ACTIONS = new Set(['closed', 'reopened', 'converted_to_draft', 'ready_for_review'])

/**
 * The state a linked PR or issue tag should show after an open, close or draft change.
 * Unlike wakeups this includes our own events: agents merge through the App,
 * and a tag that only refreshed on a wake would stay "open" after every such
 * merge.
 */
export function githubPullState(event: string, payload: unknown) {
  const parsed = payloadSchema.safeParse(payload)

  if (!['pull_request', 'issues'].includes(event) || !parsed.success) return null
  const { action, installation, repository, pull_request, issue } = parsed.data
  const pull: Payload['pull_request'] = event === 'issues' ? issue : pull_request

  if (!pull?.state || !PULL_STATE_ACTIONS.has(action ?? '')) return null

  return {
    key: `github/${String(installation.id)}/${String(repository.id)}/${String(pull.number)}`,
    state: pull.merged ? 'merged' : pull.state,
    draft: Boolean(pull.draft),
    ...(pull.merged && mergedAtOf(pull.merged_at) ? { mergedAt: mergedAtOf(pull.merged_at) } : {}),
  }
}

/** The fields a PR's open, close or draft change sets on every tag linking it. */
function pullStateSet(pullState: NonNullable<ReturnType<typeof githubPullState>>) {
  return {
    state: pullState.state,
    draft: pullState.draft,
    // Nothing blocks a merged or closed PR; an open one keeps its health until re-read.
    ...(pullState.state === 'open' ? {} : { health: null }),
    ...(pullState.mergedAt ? { mergedAt: pullState.mergedAt } : {}),
  }
}

/** Links an opened PR to the session named on its commits, if the sender can be trusted to name one. */
async function autoBindOpenedPull(event: string, payload: unknown) {
  const parsed = payloadSchema.safeParse(payload)

  if (event !== 'pull_request' || !parsed.success || parsed.data.action !== 'opened') return
  const { installation, repository, pull_request: pull, sender } = parsed.data

  if (!pull?.head || !sender || !repository.full_name) return
  await bindOpenedPull(
    installation.id,
    repository.full_name,
    { ...pull, head: pull.head },
    async () =>
      ownEvent(parsed.data)
        ? true
        : await canPush(installation.id, repository.full_name!, sender.login),
  )
}

export type ResourceTurn = {
  sessionId: string
  resourceId: string
  messageId: string
  summary: string
}

/**
 * Refreshes the tags an event may change. Returns the open PRs of a status's or
 * fork suite's commit, resolved once so the wakeups can reuse them, and the PRs
 * whose CI has settled. A tag that can't refresh keeps its last health.
 */
async function refreshHealth(event: string, payload: unknown) {
  // A fork PR's check suite names no PRs; like a status, its commit finds them.
  const commit = githubStatusCommit(event, payload) ?? githubUnattachedSuiteCommit(event, payload)
  const commitPulls = commit ? await commitPullKeys(commit) : []
  const settled = await refreshLinkedPullHealth(
    commit ? commitPulls.map((key) => ({ ...commit, key })) : githubHealthTargets(event, payload),
  )

  return { commitPulls, settled }
}

export async function routeResourceWebhook(event: string, payload: unknown, deliveryId: string) {
  await wakeLinkedSessions(event, payload, deliveryId)
  // After the wakeups, so a PR does not wake the session its own opening links.
  await autoBindOpenedPull(event, payload)
}

async function wakeLinkedSessions(event: string, payload: unknown, deliveryId: string) {
  const pullState = githubPullState(event, payload)

  if (pullState) {
    const ids = await allowedResourceRecipients(pullState.key)

    await updateLinkedPull(ids, pullState.key, pullStateSet(pullState))
  }
  const { commitPulls, settled } = await refreshHealth(event, payload)
  const events = githubResourceEvents(event, payload, commitPulls)

  if (!events.length) return
  if (!deliveryId || deliveryId.length > 200)
    throw new Error('A bounded GitHub delivery ID is required')
  let actorAllowed: Promise<boolean> | undefined

  for (const routed of events) {
    const ci = routed.ci ? settled.get(routed.key) : undefined

    if (routed.ci && !ci) continue
    const conversations = linkedConversations(routed.key)

    for await (const conversation of conversations) {
      const resource = conversation.linkedResources?.find((entry) => entry.key === routed.key)

      if (!resource) continue
      // A merged or closed PR hears the event that ended it, not late CI or redeliveries after.
      if (resource.state !== 'open' && pullState?.key !== routed.key) continue
      if (!(await resourceCredentialAllowed(conversation, resource))) continue
      // Only people who can push may wake a session; checked once, after a linked PR matches.
      if (routed.actor) {
        actorAllowed ??= canPush(routed.installationId, routed.actor.repository, routed.actor.login)
        if (!(await actorAllowed)) return
      }
      // Every suite that settles the same CI result shares one wake.
      const messageId = createHash('sha256')
        .update(JSON.stringify([conversation.sessionId, resource.id, ci ? ci.id : deliveryId]))
        .digest('hex')

      await enqueueResourceTurn({
        sessionId: conversation.sessionId,
        resourceId: resource.id,
        messageId,
        summary: ci ? ci.summary : routed.summary,
      })
    }
  }
}

export async function authorizedResourceTurn(data: ResourceTurn) {
  const conversation = await getConversationBySessionId(data.sessionId)
  const resource: SessionResource | undefined = conversation?.linkedResources?.find(
    (entry) => entry.id === data.resourceId,
  )

  if (!conversation || !resource || !(await resourceCredentialAllowed(conversation, resource)))
    return null

  return { conversation, resource }
}
