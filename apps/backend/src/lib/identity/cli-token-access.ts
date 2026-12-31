import type { CliTokenKind } from '@/lib/identity/cli-tokens'

/*
 * What each kind of CLI token, and an agent run, may not call. `requireAuth`
 * asks `cliTokenDenied` on every request one of them makes.
 */

/**
 * Both kinds, and agent runs too: minting credentials takes a real sign-in, so
 * a leaked CLI token or a run's short-lived JWT cannot outlive its own
 * revocation or expiry. That covers tokens, device-code approval
 * and device join tokens (redeemed into an independent device credential).
 */
const SESSION_ONLY: [RegExp, RegExp][] = [
  [/^POST$/, /^\/auth\/cli-tokens\/?$/],
  [/./, /^\/auth\/(sessions|mcp-connections)(\/|$)/],
  [/./, /^\/auth\/mfa(\/|$)/],
  [/./, /^\/auth\/device\/approve\/?$/],
  [/^POST$/, /^\/agent\/devices\/join-tokens\/?$/],
  // Names a program the computer runs as its owner.
  [/^PUT$/, /^\/agent\/devices\/[^/]+\/agents\/custom\/?$/],
]

/**
 * Bots (agent tokens) and tasks (agent runs) act as their user, but never on
 * the user's account, their tokens, their computers, the team's agents (including runtime
 * sign-in, terminals, desktops and browser tabs), team encryption, team membership or billing,
 * nor read instance-wide analytics, share
 * what the user owns or link a chat account to them. Other teams are refused by
 * `token-team-scope`, not here.
 */
const AGENT_DENIED: [RegExp, RegExp][] = [
  [/./, /^\/auth\/cli-tokens(\/|$)/],
  [/./, /^\/auth\/account-deletion/],
  [/^(PUT|PATCH|DELETE)$/, /^\/auth\/(me|ai-consent|usage-data)(\/|$)/],
  [/./, /^\/push\//],
  [/./, /^\/agent\/devices(\/|$)/],
  // Restarting a computer's Nuphos Desktop ends every agent on it: its person only.
  [/./, /^\/teams\/[^/]+\/computers(\/|$)/],
  [/./, /^\/teams\/[^/]+\/(runtime-terminal|runtime-desktop|browser-tabs)(\/|$)/],
  // Instance-wide analytics, as `/admin`, which takes no token at all. A panel's script has its own.
  [/./, /^\/teams\/[^/]+\/sign-in-regions\/?$/],
  // Which provider account or endpoint a runtime is signed in to, pending codes included.
  [/./, /^\/teams\/[^/]+\/agent-runtimes\/[^/]+\/login(\/|$)/],
  // The team key and encryption: reading them stays open.
  [/^(POST|PUT|PATCH|DELETE)$/, /^\/teams\/[^/]+\/(vault|encryption)(\/|$)/],
  [/./, /^\/invitations(\/|$)/],
  [/./, /^\/personal-credentials(\/|$)/],
  [/^POST$/, /^\/teams\/?$/],
  [/^POST$/, /^\/teams\/discoverable\//],
  [/^(PUT|PATCH|DELETE)$/, /^\/teams\/[^/]+(\/avatar)?\/?$/],
  [
    /^(PUT|PATCH|DELETE)$/,
    /^\/teams\/[^/]+\/(agent-runtime|agent-memory|allowed-email-domains)\/?$/,
  ],
  // Agents reach memory through save_memory and memory_get, which a team can switch off.
  [/./, /^\/agent\/memories(\/|$)/],
  // Turning Instructions off is a person's choice, not an agent's.
  [/^PUT$/, /^\/teams\/[^/]+\/instructions\/scopes(\/|$)/],
  // Every write to the team's agents and the user's agent fallback, except a
  // runtime's files and sign-in requests. A new write route is denied
  // until it is listed in the exception.
  [
    /^(POST|PUT|PATCH|DELETE)$/,
    /^\/teams\/[^/]+\/(runtime-fallbacks|(agent|claude-code|codex)-runtimes(?!\/[^/]+\/(files|sign-in-requests)(\/|$)))(\/|$)/,
  ],
  [/^(POST|PUT|PATCH|DELETE)$/, /^\/teams\/[^/]+\/(members|invitations)(\/|$)/],
  [/./, /^\/teams\/[^/]+\/(leave|billing|transfer-ownership)(\/|$)/],
  // A question card is the person's to answer or put off: what they do there is their say-so.
  [/^POST$/, /^\/agent\/conversations\/[^/]+\/decisions\/[^/]+\/(answer|resolve|snooze)\/?$/],
  // So is a tool call waiting for approval, and Full Access, which approves them all.
  [/^POST$/, /^\/agent\/conversations\/[^/]+\/tool-approvals\/[^/]+\/?$/],
  [/^PUT$/, /^\/agent\/auto-mode\/bypass\/?$/],
  // So is handing back a browser the person took over: it tells the agent they are done there.
  [/^POST$/, /^\/agent\/conversations\/[^/]+\/browser\/hand-back\/?$/],
  // So is a permission change an agent proposed: approving or rejecting it is the person's call.
  [/^POST$/, /^\/teams\/[^/]+\/permission-grant-proposals\/[^/]+\/(approve|reject)\/?$/],
  // So is what a conversation may use, which also answers a credential ask.
  [/^PATCH$/, /^\/agent\/conversations\/[^/]+\/credentials\/?$/],
  // An import makes Bots with their own instructions and schedules, as "+" on Bots does.
  [/^POST$/, /^\/agent\/bot-imports\/(preview|[^/]+\/apply)\/?$/],
  // The vault's devices and items: reading an item stays open to them.
  [/^(POST|PUT|PATCH|DELETE)$/, /^\/vault\/(devices|items)(\/|$)/],
  // A shell on a cloud instance and an on-prem cluster's connection token are new
  // access handed out to whoever asks, so they take the person, in the app.
  [
    /^POST$/,
    /^\/teams\/[^/]+\/(aws-accounts\/[^/]+\/(ec2|lightsail)|gcp-projects\/[^/]+\/gce)-instances\/[^/]+\/ssh-access\/?$/,
  ],
  [/^POST$/, /^\/teams\/[^/]+\/onprem-clusters\/[^/]+\/rotate-token\/?$/],
  // Agents post with channel_post, which wakes the others once at turn end; an agent
  // token or run posting here would count as a person and wake every agent at once, itself too.
  [/^POST$/, /^\/agent\/conversations\/[^/]+\/channel-messages\/?$/],
  // Who may see, join or use what the person owns is the person's to share: inviting
  // (which can give use of their computer), opening a conversation to the team, making
  // a Bot public and bringing a Bot into a group chat, a Slack channel or a Telegram chat. Reading stays open.
  [/^POST$/, /^\/agent\/conversations\/[^/]+\/(participants|agents)\/?$/],
  [/^PATCH$/, /^\/agent\/conversations\/[^/]+\/(access|visibility)\/?$/],
  [/^POST$/, /^(\/teams\/[^/]+)?\/slack\/mappings\/[^/]+\/[^/]+\/bots\/?$/],
  [/^POST$/, /^\/teams\/[^/]+\/telegram\/chats\/[^/]+\/bots\/?$/],
  // Switching a connection between its owner's own and shared with the whole team. On-prem
  // clusters serve it at /member-access, as their /access reports what the cluster allows.
  [/^PUT$/, /^\/teams\/[^/]+\/[^/]+\/[^/]+\/(member-)?access\/?$/],
  // Linking a chat account makes whoever holds it act as the person, so linking
  // and unlinking take the person: Slack, Lark and Discord.
  [/^(PUT|DELETE)$/, /^\/slack\/user-mappings(\/|$)/],
  [/^POST$/, /^\/lark\/pair-code\/?$/],
  [/^DELETE$/, /^\/lark\/user-mappings(\/|$)/],
  [/^POST$/, /^\/teams\/[^/]+\/discord-installations\/start-(link|oauth)\/?$/],
  [/^POST$/, /^\/teams\/[^/]+\/slack-installations\/start-oauth\/?$/],
  // Connecting a Slack or Lark channel routes its messages to the team and lets the team post
  // there, and disconnecting it deletes what it held: a team admin's call, in the app. A
  // conversation still manages its team's Slack channels through its own scoped routes.
  [/^(PUT|DELETE)$/, /^(\/teams\/[^/]+)?\/slack\/mappings(\/[^/]+\/[^/]+)?\/?$/],
  [/^(PUT|DELETE)$/, /^\/lark\/mappings(\/[^/]+)?\/?$/],
  // So is connecting the team's Lark app, or removing its Slack, Lark or Discord app, which
  // drops every channel connected through it, and turning a Discord channel on or off.
  [/^(PUT|DELETE)$/, /^\/teams\/[^/]+\/(slack|lark|discord)-installations\/?$/],
  [/^(PUT|DELETE)$/, /^\/teams\/[^/]+\/discord-installations\/channels\/[^/]+\/?$/],
  // A member's WhatsApp agent answers only that member, so connecting or removing it is theirs.
  [/^(PUT|DELETE)$/, /^\/whatsapp\/?$/],
]

/**
 * Agent runs only. An agent token reacts as its agent; a run has no name of
 * its own there and would react as its person, so it reacts with
 * `message_react`, which names the agent.
 */
const RUN_DENIED: [RegExp, RegExp][] = [
  [/./, /^\/agent\/conversations\/[^/]+\/messages\/[^/]+\/reactions(\/|$)/],
]

/** Every rule above, for the test that checks each one against the served routes. */
export const TOKEN_RULES = { SESSION_ONLY, AGENT_DENIED, RUN_DENIED }

/** All a Bot's token may do: read and post in a channel (its Bot's: `routes-channels-bot`). */
const BOT_ONLY = /^\/agent\/conversations\/[^/]+\/channel-messages\/?$/

/** Why this CLI token or agent run may not make this request, or null when it may. */
export function cliTokenDenied(
  cliToken: { kind: CliTokenKind | 'run'; botSessionId?: string },
  method: string,
  path: string,
): string | null {
  const hit = (rules: [RegExp, RegExp][]) => rules.some(([m, p]) => m.test(method) && p.test(path))

  // Its posts wake the channel as its Bot's do, not as a person's (see AGENT_DENIED).
  if (cliToken.botSessionId) {
    return /^(GET|POST)$/.test(method) && BOT_ONLY.test(path)
      ? null
      : 'A Bot token can only read and post in its Bot’s channels.'
  }

  if (hit(SESSION_ONLY)) return 'Sign in on nuphos.ai to do this; a CLI token or agent run cannot.'
  if (cliToken.kind !== 'personal' && hit(AGENT_DENIED)) {
    return 'A bot or task cannot manage the account, its tokens, computers, agents and their screens, vault, team encryption, membership or billing, read instance-wide analytics, post in channels as its person, share what its person owns, link chat accounts, or answer its person’s questions, tool approvals, permission requests and credential choices.'
  }
  if (cliToken.kind === 'run' && hit(RUN_DENIED)) {
    return 'A task reacts with message_react, as itself.'
  }

  return null
}

/**
 * Whether a request comes from an agent token rather than from the person, for
 * routes that allow one but not every option they offer. An agent run signs in
 * with such a token too.
 */
export function isAgentCredential(cliToken: { kind: CliTokenKind } | undefined): boolean {
  return cliToken !== undefined && cliToken.kind !== 'personal'
}
