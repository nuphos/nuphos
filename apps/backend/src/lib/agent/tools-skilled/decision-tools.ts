import { tool } from 'ai'
import { z } from 'zod'

import { PERSONAL_CREDENTIAL_PROVIDERS } from '@/models/personal-credentials'

import { contextFields } from './decision-about'
import {
  bodyField,
  bodyRequired,
  filesField,
  multiSelectField,
  optionsField,
  questionField,
  questionsField,
  requestIdField,
  writtenQuestions,
} from './decision-fields'
import { secretFieldsProblem, secretInstruction, secretSchema } from './decision-secrets'
import { labelField, withLabel } from './labeling'

import type { WrittenQuestion } from './decision-fields'
import type { ExplicitUserDecision } from './types'
import type { AgentSessionOrigin } from '@/lib/agent/message-origin'
import type { SelectionKey } from '@/lib/claude-code-preview/credential-lister'

// Connectors the desktop's in-chat Connect card can bind and then select for the conversation,
// each with the credential selection field its bindings land in; selecting one answers the question.
export const CONNECTABLE_PROVIDERS = {
  github: 'githubInstallationIds',
  gitlab: 'gitlabBindingIds',
  linear: 'linearWorkspaceIds',
  jira: 'jiraSiteIds',
  asana: 'asanaAccountIds',
  sentry: 'sentryAccountIds',
  posthog: 'posthogIntegrationIds',
  plaud: 'plaudAccountIds',
  figma: 'figmaIntegrationIds',
  supabase: 'supabaseIntegrationIds',
  vercel: 'vercelIntegrationIds',
  canva: 'canvaIntegrationIds',
  grafana: 'grafanaInstanceIds',
  sonarqube: 'sonarqubeIntegrationIds',
  notion: 'notionIntegrationIds',
  upstash: 'upstashAccountIds',
  resend: 'resendIntegrationIds',
  trello: 'trelloIntegrationIds',
  cloudflare: 'cloudflareAccountIds',
  betterstack: 'betterStackIntegrationIds',
  'uptime-kuma': 'uptimeKumaInstanceIds',
  tailscale: 'tailscaleClientIds',
  zeabur: 'zeaburIds',
  vanta: 'vantaIntegrationIds',
  secureframe: 'secureframeIntegrationIds',
  aws: 'awsRoleIds',
  gcp: 'gcpServiceAccountIds',
  azure: 'azureAccountIds',
  linode: 'linodeAccountIds',
  hetzner: 'hetznerAccountIds',
  tencent: 'tencentAccountIds',
  aliyun: 'aliyunAccountIds',
  volcengine: 'volcengineAccountIds',
  huawei: 'huaweiAccountIds',
  'onprem-k8s': 'onpremClusterIds',
} as const satisfies Record<string, SelectionKey>

export type ConnectableProvider = keyof typeof CONNECTABLE_PROVIDERS

/** The member's own credential, named as list_credentials names it: only its selection answers. */
export const PERSONAL_CREDENTIAL_REF = z
  .object({ provider: z.literal('personal'), id: z.enum(PERSONAL_CREDENTIAL_PROVIDERS) })
  .strict()

export type PersonalCredentialRef = z.infer<typeof PERSONAL_CREDENTIAL_REF>

export function isPersonalCredentialRef(value: unknown): value is PersonalCredentialRef {
  return PERSONAL_CREDENTIAL_REF.safeParse(value).success
}

/** A `computer` card's answers, which its clients draw as its own buttons. */
export const COMPUTER_OPTIONS = ["I'm done", 'Skip'] as const

/** Whether agents are offered `computer` cards, now that its clients show the desktop live (#4977). */
export const COMPUTER_CARDS = true

const PROVIDER_NAMES = Object.keys(CONNECTABLE_PROVIDERS) as [
  ConnectableProvider,
  ...ConnectableProvider[],
]

/** `gcp` is the one name a model mistakes for the member's own Google account, so it carries its own description. */
const PROVIDER_ITEM = z.union([
  z
    .literal('gcp')
    .describe(
      "A Google Cloud project (GKE, Compute Engine, IAM). Never the member's Gmail, Google Drive, Google Calendar or Google account: ask for those with `credentials`.",
    ),
  z.enum(
    PROVIDER_NAMES.filter((name) => name !== 'gcp') as [
      Exclude<ConnectableProvider, 'gcp'>,
      ...Exclude<ConnectableProvider, 'gcp'>[],
    ],
  ),
])

export function isConnectableProvider(name: unknown): name is ConnectableProvider {
  return typeof name === 'string' && Object.hasOwn(CONNECTABLE_PROVIDERS, name)
}

/**
 * Why an integration request names its target wrongly: `credentials` takes only
 * the member's own credential, and never together with `providers`, which asks
 * for any access of a kind; mixing them would leave it unclear what answers it.
 */
export function integrationTargetProblem(input: {
  providers?: unknown
  credentials?: unknown
}): string | null {
  if (input.credentials === undefined) return null
  if (!Array.isArray(input.credentials) || !input.credentials.every(isPersonalCredentialRef)) {
    return "`credentials` names only the member's own credential, {provider: 'personal', id} with id one of github, linear, gmail, google-drive, google-calendar, google-sheets, google-docs, google-slides, outlook, outlook-calendar, onedrive, microsoft-teams; ask for team access with `providers`."
  }
  if (input.providers !== undefined) {
    return "Pass either `providers` (any access of that kind, a team binding included) or `credentials` (only the member's own), not both: ask one question per target."
  }

  return null
}

/** Why a request's Connect or secure input card cannot be asked as its input names it. */
export function cardProblem(input: Record<string, unknown>): string | null {
  return integrationTargetProblem(input) ?? secretFieldsProblem(input)
}

/** A card's body with its `questions` written out after it. */
export function withQuestionsInBody(input: {
  body?: string
  questions?: readonly WrittenQuestion[]
}): string | undefined {
  if (!input.questions?.length) return input.body

  return `${input.body ?? ''}${writtenQuestions(input.questions)}`
}

/** The body the agent wrote: without its questions' written-out list, only when it ends with exactly that. */
export function ownBody(
  body: string | undefined,
  questions: readonly WrittenQuestion[] | undefined,
): string | undefined {
  const written = questions?.length ? writtenQuestions(questions) : undefined

  return written && body?.endsWith(written) ? body.slice(0, -written.length) || undefined : body
}

type UserDecisionDeps = {
  agentOrigin: AgentSessionOrigin
  onExplicitUserDecision?: (decision: ExplicitUserDecision) => void
}

export function createUserDecisionTools(deps: UserDecisionDeps): Record<string, unknown> {
  const { agentOrigin, onExplicitUserDecision } = deps
  const userDecisionTools: Record<string, unknown> = {}

  if (agentOrigin === 'user' && onExplicitUserDecision) {
    userDecisionTools.request_user_decision = tool({
      description:
        'Ask the user a choice only they can make, as a card they answer in the conversation or their Inbox. ' +
        'Use this for a preference, approval for a risky/costly/irreversible action, a credential or secret the tools cannot obtain, an integration the user must connect, or a material risk tradeoff. ' +
        'Do not use it for facts you can inspect, safe read-only work, or to avoid finishing the task. ' +
        'Whenever you would stop and wait for the user to choose or approve something, even a small choice or an offer of a next step, open a card: options written only in chat text never reach their Inbox. ' +
        "First search memory_get for the question's concrete terms: it may be answered already. " +
        'For an integration or cloud account the task needs that is not connected, or not selected for this conversation, use category `integration` with `providers`: the Desktop app shows a Connect card. ' +
        "`providers` asks for any access of that kind: a team binding answers it too. For the member's own account (their own Gmail, Google Drive, Google Calendar, Outlook, Outlook Calendar, OneDrive, Microsoft Teams, GitHub or Linear), pass it in `credentials` as a (provider, id) pair instead, e.g. {provider: 'personal', id: 'gmail'}, whether or not they have connected it yet: only selecting it answers the question. Never ask for their mail, files or calendar with `providers`: `gcp` is a Google Cloud project, not their Google account. Ask for it only when the task needs the member's own token, not to act as them on a team binding. " +
        'Never ask in a free-text question to tick a credential in the picker: only a question with `providers` resolves itself, and resumes you, once that credential is selected, by the user or by a parent agent. ' +
        'Name only providers the task actually needs. Do not use `providers` when the credential is already selected and a call fails with AccessDenied or 403 (connecting another account does not fix missing permissions), or for MCP servers. ' +
        'For an API key, password or other secret only the user can type, use category `credential` with `secretName`: in the Desktop app the user then gets a masked input that writes the value to a file on this runtime, never into the conversation. Never ask the user to paste a secret into chat. ' +
        "When you are filling in a form on a website and it needs the user's own details (an ID number, a date of birth, a booking reference), ask for all of them in one such card: add `fields`, one per detail, and `site`, the host they will be entered on. Decide the page's other options yourself, then enter the saved values with local_browser `fill`. " +
        (COMPUTER_CARDS
          ? "For a step only the person can do on a computer, such as a sign-in whose password you do not have, a QR code or a human check, use category `computer` for the computer where that page is open: you are not tied to one computer, and any computer selected for this conversation can be handed over. Open the page there first (local_browser on that device, or the nuphos-desktop tools on your own desktop), then pass its deviceId in `device`; omit `device` for the computer you run on. The user gets a card with a live view of that computer's desktop and Take over, I'm done and Skip, and your input tools on it wait while they hold it. Say in `body` what they need to do there. Do not set `options`; the card has its own. "
          : '') +
        'Put choices in `options`, never in the question text. The user can always answer in their own words instead. ' +
        'Ask related questions together in one call through `questions` rather than one card after another. ' +
        "Write `question`, `body` and `options` in the user's language from the Response language section, even when the messages you received are in another language: the user reads the card, not your prompt. " +
        'The card is listed in the Inbox until answered, so `body` must hold all they need to decide, without the chat. It is required, except for `credential` and `integration` questions, whose own card explains them. ' +
        'Attach what they decide from, such as a screenshot or a report, in `files`: transfer group ids you pushed, as channel_post takes them; the card shows them as file cards. ' +
        'When it is about a PR or issue linked with bind_session_resource, or another of your conversations (a sub-agent thread, or the session that will act on the answer), name them in `about`: their changes then remind you of the question, to withdraw or update it, and the conversations named are told the answer too, so they need not ask again. ' +
        'The result carries a `requestId`; while the question is open, update_user_decision corrects it and withdraw_user_decision removes it once it no longer applies. ' +
        'After it returns, never make the choice yourself or do the work that depends on it. You may continue with work that does not depend on the answer, or end your turn: the answer arrives as a new message either way.',
      // Strict: a misnamed field, e.g. `choices` for `options`, is refused rather than dropped.
      inputSchema: z
        .strictObject({
          label: labelField,
          category: z.enum([
            'preference',
            'approval',
            'credential',
            'integration',
            'risk_tradeoff',
            ...(COMPUTER_CARDS ? (['computer'] as const) : []),
          ]),
          question: questionField,
          body: bodyField.optional(),
          options: optionsField.optional(),
          multiSelect: multiSelectField.optional(),
          questions: questionsField.optional(),
          files: filesField.optional(),
          providers: z
            .array(PROVIDER_ITEM)
            .min(1)
            .max(6)
            .optional()
            .describe('With category `integration`: integrations or cloud accounts to connect.'),
          credentials: z
            .array(PERSONAL_CREDENTIAL_REF)
            .min(1)
            .max(2)
            .optional()
            .describe(
              "With category `integration`: the member's own credential, connected or not, e.g. {provider: 'personal', id: 'github'}.",
            ),
          ...secretSchema,
          device: z.string().optional().describe('`computer` only: the computer to hand over.'),
          ...contextFields,
        })
        .superRefine(bodyRequired),
      execute: async (input) => {
        const problem = cardProblem(input)

        if (problem) throw new Error(problem)
        const { label: _label, category, question, body, multiSelect, questions, files } = input
        const options = category === 'computer' ? [...COMPUTER_OPTIONS] : input.options
        const providers = category === 'integration' ? input.providers : undefined
        const credentials = category === 'integration' ? input.credentials : undefined
        const secretName = category === 'credential' ? input.secretName : undefined
        const fields = secretName ? input.fields : undefined
        const decision: ExplicitUserDecision = {
          category,
          question,
          ...(body ? { body } : {}),
          ...(options ? { options } : {}),
          ...(options && multiSelect ? { multiSelect } : {}),
          ...(questions ? { questions } : {}),
          ...(files?.length ? { files } : {}),
        }

        onExplicitUserDecision(decision)

        return {
          ok: true,
          status: 'awaiting_user_decision',
          ...decision,
          ...(providers ? { providers } : {}),
          ...(credentials ? { credentials } : {}),
          ...(secretName ? { secretName } : {}),
          ...(fields ? { fields, site: input.site } : {}),
          instruction:
            category === 'computer'
              ? 'The user sees a card for your desktop below your message; point to it in one short sentence. Leave the desktop as it is and end your turn: when they hand it back or skip the step, you are told in a new message. Then look at the desktop to see what they did.'
              : providers || credentials
                ? 'The user sees a Connect card for these below your message; point to it in one short sentence that refers to "the card below" (never "above"). Once one is selected for this conversation, you are told so in a new message and continue from there.'
                : secretName
                  ? secretInstruction(fields, input.forConnector === true)
                  : 'Do not choose on their behalf or do the work that depends on the answer. Continue only with work that does not depend on it, or end your turn; the answer arrives as a new message.',
        }
      },
    })
    // No execute: these change the stored request, so only the runtime that keeps it handles them.
    userDecisionTools.update_user_decision = tool({
      description:
        'Correct a question you asked with request_user_decision that is still waiting for the user, e.g. when new findings change its context or choices. ' +
        'Pass only the fields to change; `questions` replaces all of them. ' +
        'Once the user has answered or dismissed it nothing changes: when the answer has not reached you yet, the result gives it as `notice`. Never ask a closed question again.',
      inputSchema: z.object({
        label: labelField,
        requestId: requestIdField,
        question: questionField.optional(),
        body: bodyField.optional(),
        options: optionsField.optional(),
        multiSelect: multiSelectField.optional(),
        questions: questionsField.optional(),
      }),
    })
    userDecisionTools.withdraw_user_decision = tool({
      description:
        'Withdraw a question you asked with request_user_decision that no longer needs an answer, so it leaves the Inbox. ' +
        'You may also withdraw one another conversation asked `about` this one, when your plan no longer matches what it asks the user to approve; ask again with the corrected plan. Only its asker can update it. ' +
        'Once the user has answered or dismissed it nothing is withdrawn: when the answer has not reached you yet, the result gives it as `notice`. Never ask a closed question again.',
      inputSchema: z.object({ label: labelField, requestId: requestIdField }),
    })
    userDecisionTools.list_user_decisions = tool({
      description:
        'List the questions you asked with request_user_decision that are still waiting for the user, oldest first, each with its `requestId`. ' +
        'Check it before asking again, and to find the requestId for update_user_decision or withdraw_user_decision. ' +
        'A request with `snoozedUntil` was set aside by the user until then: it is still open, so do not ask it again or remind them before that time. ' +
        'A question answered while your turn runs is under `closed`, with the answer as `notice`; a question in neither list was answered, dismissed or withdrawn. Never ask either again.',
      inputSchema: z.object({ label: labelField }),
    })
  }

  return userDecisionTools
}
