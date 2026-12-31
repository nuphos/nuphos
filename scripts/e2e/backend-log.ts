// What the backend logged, one JSON line per entry, for the run to check.
import { readFileSync } from 'node:fs'

import { logPath } from './processes.ts'

// Refused on purpose: no social sign-in, a private binding, a computer taken over or
// unregistered, a typo, another's personal dashboard, a panel this stack cannot run, and a
// fallback change refused (#3184).
const EXPECTED_FAILURE =
  /"path":"\/auth\/social\/login"|Social sign-in is not configured|"error_code":"(gitlab_binding_access_denied|binding_private|sonarqube_integration_access_denied|device_held|device_not_found|invalid_email|dashboard_not_found)"|"event":"dashboard\.panel\.exec_failed".*"kind":"runtime_outdated"|"path":"\/teams\/[^"]+\/runtime-fallbacks\/[^"]+","status":403/

// The fixture agent refuses prompts as too long, in DeepSeek's words (#3160, #6296) and after a
// failed compaction in Claude's, and as unable to reach its API (#3401) on purpose too.
const TOO_LONG =
  /Internal error: (?:Prompt is too long|The total text input size exceeds 8 MB|API Error: Unable to connect to API \(EPROTO\))/

// A turn that finds the agent host stopped on purpose, which the queue retries once it is back
// (#3265), or which a Bot's chat says in a line (#3260).
const HOST_STOPPED =
  /"event":"agent\.(trigger\.request\.error|chat\.run\.error_frame_appended|channel\.turn_failed)".*Failed to connect to OpenAB ACP endpoint/

// Another member's personal binding, which an Admin's request finds hidden on purpose (#7212).
const HIDDEN_BINDING = /"error_code":"(?:gitlab_binding|sonarqube_integration)_not_bound"/

// A resume that lost the race with a finished stream (#3684), or that finds no conversation
// because the first request never reached the backend (#7402), which Desktop starts afresh from.
const NOT_RESUMABLE =
  /code":"stream_not_resumable"|"path":"\/agent\/chat","status":404,"error_code":"not_found"|"client_phase":"fresh_start_fallback"/

// A chat between two Bots that a scenario stored, listed and deleted (#7440). Desktop keeps the
// listed row until its next refresh and loads its recent chats ahead, so it can ask for the
// deleted chat after the scenario ended, inside the next one.
const BOT_DM_DELETED =
  /"path":"\/agent\/conversations\/e2e-bot-dm(?:\/[a-z]+)?","status":404,"error_code":"not_found"/

// A computer card's desktop stream that a card may ask for before the computer reports the
// screen it just opened (404), or that its view leaves before the stream opens as a scenario
// moves on, which the backend answers 499 client_closed (#5879). Any other 499 there counts.
export const DESKTOP_STREAM_LEFT =
  /\/runtime-desktop\/[^"]+","status":(?:404|499,"error_code":"client_closed")/u

/** The lines the backend logged since `from` lines in. */
export function backendLog(from = 0): string[] {
  return readFileSync(logPath('backend'), 'utf8').split('\n').slice(from)
}

// The log ends in a newline, so the last element of the split is the line still to come.
// Counting it would make `backendLog(backendLines())` skip the first line logged after the mark.
export const backendLines = () => backendLog().length - 1

/** The backend's refused or failed requests and logged errors since `from` lines in, but those `expected` of the scenario asking. */
export function backendFailures(from: number, expected?: RegExp): string[] {
  return backendLog(from).filter(
    (line) =>
      /"level":"error"|"status":[45]\d\d/.test(line) &&
      !EXPECTED_FAILURE.test(line) &&
      !TOO_LONG.test(line) &&
      !HOST_STOPPED.test(line) &&
      !NOT_RESUMABLE.test(line) &&
      !HIDDEN_BINDING.test(line) &&
      !BOT_DM_DELETED.test(line) &&
      !expected?.test(line),
  )
}

/** The device the app itself opened a tunnel for, among the fixture agents' computers. */
export function appDeviceId(stack: { agentDeviceIds: () => string[] }): string | undefined {
  const ids = stack.agentDeviceIds()

  return backendLog()
    .map((line) => /"agent\.local_runtime\.tunnel_opened".*"device_id":"([^"]+)"/.exec(line)?.[1])
    .find((id) => id && !ids.includes(id))
}

/** The runtime of a fixture computer's agent, for a Bot or Task that must run on it. */
export async function fixtureRuntimeId(
  stack: { apiUrl: string; teamId: string; token: string },
  computer = 'E2E fixture agent',
) {
  const response = await fetch(`${stack.apiUrl}/teams/${stack.teamId}/agent-runtimes`, {
    headers: { authorization: `Bearer ${stack.token}` },
  })
  const { runtimes } = (await response.json()) as { runtimes: { id: string; label: string }[] }
  const id = runtimes.find((runtime) => runtime.label.endsWith(` in ${computer}`))?.id

  if (!id) throw new Error(`No agent on ${computer}, got ${response.status}`)

  return id
}
