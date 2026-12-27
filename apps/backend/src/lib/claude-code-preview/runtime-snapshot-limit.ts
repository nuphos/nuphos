import { redactTokenShapesSync } from '@/lib/secrets/scan'

// Longer than any key the redaction matches. A cut can split a key and leave a
// part nothing matches, so this much more is redacted and then dropped.
export const CUT_MARGIN = 20_000

// The runtime chooses how long its own text is, and a snapshot is redacted,
// stored and listed whole. One over this keeps what says what the session is
// doing and what it is asking, and loses the rest. Its requests are shortened
// only when they do not fit on their own.
const MAX_SNAPSHOT_CHARS = 512 * 1024
// Ten requests at these sizes, with the commands, stay under the snapshot limit
// however JSON escapes them.
const MAX_KEPT_REQUESTS = 10
const MAX_KEPT_TEXT = 200
const MAX_KEPT_TITLE = 500
const MAX_KEPT_INPUT = 2_000

const short = (value: unknown) =>
  typeof value === 'string' ? value.slice(0, MAX_KEPT_TEXT) : undefined

// The start of a text, saying that it was cut. A cut can split a key and leave a
// part nothing matches. A wider cut has that key whole, so only what the two
// redact alike is kept.
function startOf(value: unknown, limit = MAX_KEPT_TEXT) {
  if (typeof value !== 'string') return
  if (value.length <= limit) return value
  const end = limit + CUT_MARGIN
  const redacted = redactTokenShapesSync(value.slice(0, end))
  const wider =
    value.length > end ? redactTokenShapesSync(value.slice(0, end + CUT_MARGIN)) : redacted
  let kept = 0

  while (kept < Math.min(limit, redacted.length) && redacted[kept] === wider[kept]) kept += 1

  return `${redacted.slice(0, kept).replace(/[\uD800-\uDBFF]$/, '')}… [truncated]`
}

const asText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value)

// A person approves by what they see. A long input is shown from its start, its
// shortest fields first, so a long body does not hide the command or the path.
function keptInput(input: unknown) {
  if (input === undefined) return input
  const fields: [string, unknown][] =
    input && typeof input === 'object' ? Object.entries(input) : [['input', input]]
  const text = fields
    .map(([name, value]) => [name, asText(value)] as const)
    .sort(([, a], [, b]) => a.length - b.length)
    .map(([name, value]) => `${name}: ${value}`)
    .join('\n')

  return text.length <= MAX_KEPT_INPUT ? input : { truncated: startOf(text, MAX_KEPT_INPUT) }
}

// A client runs the call from this, so its input is whole or left out, never cut.
function keptClientTool(value: unknown) {
  const { toolName, streamId, input } = value as Record<string, unknown>
  const whole = input !== undefined && JSON.stringify(input).length <= MAX_KEPT_INPUT

  return { toolName: short(toolName), streamId: short(streamId), ...(whole ? { input } : {}) }
}

function keptRequest(value: unknown) {
  const { waitId, kind, label, ref, createdAt, clientTool, toolCall } = (value ?? {}) as Record<
    string,
    unknown
  >
  const call = toolCall as { title?: unknown; input?: unknown } | undefined

  return {
    waitId: short(waitId),
    kind: short(kind),
    label: startOf(label),
    ref: short(ref),
    createdAt: Number(createdAt) || 0,
    ...(clientTool ? { clientTool: keptClientTool(clientTool) } : {}),
    ...(call
      ? {
          toolCall: {
            title: startOf(call.title, MAX_KEPT_TITLE),
            input: keptInput(call.input),
          },
        }
      : {}),
  }
}

export function withinLimit(snapshot: Record<string, unknown>): Record<string, unknown> {
  // Only this says a snapshot was cut.
  delete snapshot.cutFrom
  const { length } = JSON.stringify(snapshot)

  if (length <= MAX_SNAPSHOT_CHARS) return snapshot
  const actions = snapshot.actions as Record<string, unknown> | undefined

  const requests = Array.isArray(snapshot.requests) ? snapshot.requests : undefined
  const cut = {
    schemaVersion: snapshot.schemaVersion === 2 ? 2 : undefined,
    state: snapshot.state,
    epoch: short(snapshot.epoch),
    revision: snapshot.revision,
    phase: short(snapshot.phase),
    label: startOf(snapshot.label),
    providerState: short(snapshot.providerState),
    providerEpoch: short(snapshot.providerEpoch),
    operation: short(snapshot.operation),
    requestPending: snapshot.requestPending === true,
    actions: actions && {
      send: actions.send === true,
      cancel: actions.cancel === true,
      steer: actions.steer === true,
      reply: typeof actions.reply === 'boolean' ? actions.reply : undefined,
    },
    requests,
    tools: [],
    commands: snapshot.commands,
    cutFrom: length,
  }

  if (!requests || JSON.stringify(cut).length <= MAX_SNAPSHOT_CHARS) return cut

  return { ...cut, requests: requests.slice(0, MAX_KEPT_REQUESTS).map(keptRequest) }
}
