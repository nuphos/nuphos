import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import {
  installSessionModules,
  patchRuntimeDefaults,
  patchSkillsRefresh,
  verifyAdapterBundle,
} from '../patch-session.mjs'
import { patchClaudeAskUserQuestion } from './ask-user-question.mjs'
import { patchClaudeDefaultEffort } from './default-effort.mjs'
import { patchClaudeMcpDelivery } from './mcp-delivery.mjs'
import { patchClaudeSessionState } from './session-state.mjs'
import { patchClaudeLoginResult, patchClaudeTurnCompletion } from './turn-completion.mjs'

const target = process.argv[2]
const source = readFileSync(target, 'utf8')
verifyAdapterBundle(
  source,
  'Claude',
  '0eeabe7242f82b2a27bd9a98c9812ff7fb29c4a67c1d289947b88bcacceb8548',
)
// The adapter resolves settings for its own choices (permission mode, model)
// separately from the query; it must read the same user-only sources.
const settingsTarget = new URL('settings.js', pathToFileURL(target))
const settingsCall = 'await resolveSettings({ cwd: this.cwd });'
const settingsSource = readFileSync(settingsTarget, 'utf8')
if (settingsSource.split(settingsCall).length !== 2)
  throw new Error('Expected one Claude adapter settings resolution.')
writeFileSync(
  settingsTarget,
  settingsSource.replace(
    settingsCall,
    'await resolveSettings({ cwd: this.cwd, settingSources: ["user"] });',
  ),
)
const mcpAnchor = '            for (const server of params.mcpServers) {'
if (source.split(mcpAnchor).length !== 2) throw new Error('Expected one Claude MCP server handoff.')
let patched = patchClaudeMcpDelivery(
  patchClaudeAskUserQuestion(
    patchClaudeDefaultEffort(
      patchClaudeSessionState(patchClaudeLoginResult(patchClaudeTurnCompletion(source))),
    ),
  ),
).replace(
  mcpAnchor,
  '            for (const server of nuphosBridgeMcpServers(params.mcpServers)) {',
)
const envStart =
  '        const env = {\n            ...process.env,\n            ...userProvidedOptions?.env,'
const envEnd = '            CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",\n        };'
if (patched.split(envStart).length !== 2 || patched.split(envEnd).length !== 2)
  throw new Error('Expected one Claude SDK session environment handoff.')
patched = patched
  .replace(envStart, envStart.replace('const env = {', 'const env = nuphosClaudeSessionEnv({'))
  .replace(
    envEnd,
    envEnd.replace(
      '};',
      `}, userProvidedOptions?.env, process.env, Date.now(), await nuphosVaultToken());
        // Settings env overrides the child environment in Claude Code. Pin the
        // session paths at the programmatic tier too, just like provider routing.
        if (env.NUPHOS_SESSION_HOME) {
            const sessionSettings = typeof settings === "string"
                ? JSON.parse(await fs.readFile(path.resolve(params.cwd, settings), "utf8"))
                : settings;
            settings = { ...sessionSettings, env: {
                ...sessionSettings?.env,
                ...nuphosSessionHomeEnv(userProvidedOptions?.env),
            } };
        }`,
    ),
  )
// Claude Code predicts the next user prompt a few seconds after each turn ends.
// The adapter drops it; forward it so the composer can offer it as ghost text.
const suggestionCase =
  '                    case "tool_use_summary":\n                    case "prompt_suggestion":\n                        break;'
const optionsAnchor = '            settingSources: ["user", "project", "local"],\n'
if (patched.split(suggestionCase).length !== 2 || patched.split(optionsAnchor).length !== 2)
  throw new Error('Expected one Claude prompt suggestion handoff.')
patched = patched
  .replace(
    optionsAnchor,
    '            settingSources: ["user"],\n            promptSuggestions: true,\n',
  )
  .replace(
    suggestionCase,
    `                    case "prompt_suggestion":
                        void this.client.sessionUpdate({
                            sessionId: params.sessionId,
                            update: { sessionUpdate: "session_info_update", _meta: {
                                "ai.nuphos/promptSuggestion": { suggestion: message.suggestion }
                            }}
                        }).catch((error) => this.logger.error("Could not publish prompt suggestion", error));
                        break;
                    case "tool_use_summary":
                        break;`,
  )
// The adapter announces compaction as reply text ("Compacting...", "Compacting
// completed."), which stays in the answer. Report it as a step instead, in the
// shape codex-acp uses, so both runtimes show it the same way. Claude Code may
// say "compacting" again before the result; that is the same step, not a new one.
const compactionUpdate = (sessionUpdate, fields) =>
  [`sessionUpdate: "${sessionUpdate}"`, 'toolCallId: compactionStep', 'kind: "other"', ...fields]
    .concat('_meta: { contextCompaction: true },')
    .join(',\n                                            ')
// Claude Code first tries to summarize only the older messages. With too few to
// split it reports "too_few_groups" at once, having done nothing, and carries on
// or starts a full compaction. Wait briefly for that report and show no step.
const skipEmptyCompaction = `pendingNext ??= session.query.next().then((result) => ({ kind: "message", result }));
                                    const reported = await Promise.race([pendingNext, new Promise((resolve) => setTimeout(resolve, 500))]);
                                    if (reported?.result.value?.compact_error === "too_few_groups") break;`
const compactionBanners = [
  [
    '                                if (message.status === "compacting") {\n                                    compactionInProgress = true;\n                                    await sendUpdate({\n                                        sessionId: message.session_id,\n                                        update: {\n                                            sessionUpdate: "agent_message_chunk",\n                                            content: { type: "text", text: "Compacting..." },',
    `                                if (message.status === "compacting" && !compactionInProgress) {\n                                    ${skipEmptyCompaction}\n                                    compactionInProgress = \`compaction-\${message.uuid}\`;\n                                    const compactionStep = compactionInProgress;\n                                    await sendUpdate({\n                                        sessionId: message.session_id,\n                                        update: {\n                                            ${compactionUpdate('tool_call', ['title: "Context compacting"', 'status: "in_progress"'])}`,
  ],
  [
    '                                    compactionInProgress = false;\n                                    await sendUpdate({\n                                        sessionId: message.session_id,\n                                        update: {\n                                            sessionUpdate: "agent_message_chunk",\n                                            content: { type: "text", text: "\\n\\nCompacting completed." },',
    `                                    const compactionStep = compactionInProgress;\n                                    compactionInProgress = false;\n                                    await sendUpdate({\n                                        sessionId: message.session_id,\n                                        update: {\n                                            ${compactionUpdate('tool_call_update', ['title: "Context compacted"', 'status: "completed"'])}`,
  ],
  [
    '                                    compactionInProgress = false;\n                                    const reason = message.compact_error ? `: ${message.compact_error}` : ".";\n                                    await sendUpdate({\n                                        sessionId: message.session_id,\n                                        update: {\n                                            sessionUpdate: "agent_message_chunk",\n                                            content: { type: "text", text: `\\n\\nCompacting failed${reason}` },',
    `                                    const compactionStep = compactionInProgress;\n                                    compactionInProgress = false;\n                                    await sendUpdate({\n                                        sessionId: message.session_id,\n                                        update: {\n                                            ${compactionUpdate('tool_call_update', ['title: "Context compaction failed"', 'status: "failed"', 'rawOutput: message.compact_error'])}`,
  ],
]
for (const [banner, step] of compactionBanners) {
  if (patched.split(banner).length !== 2) throw new Error('Expected one Claude compaction banner.')
  patched = patched.replace(banner, step)
}
// The forced cancel can fire while the loop is handling a message, such as during
// the wait above. An abort that already happened never reaches a new listener.
const abortWait = 'const raced = await Promise.race([nextMessage, abortRace]);'
if (patched.split(abortWait).length !== 2) throw new Error('Expected one Claude abort wait.')
patched = patched.replace(
  abortWait,
  'const raced = cancelController.signal.aborted ? "abort" : await Promise.race([nextMessage, abortRace]);',
)
// `result.modelUsage` is a running total that Claude Code restores from the
// transcript when it resumes a session, but the adapter starts every session
// with an empty reading, so the first turn after a resume was charged the whole
// session's history. A resumed session's first reading only seeds the baseline;
// that turn is counted from the result's own per-turn `usage`, as upstream 0.112
// does. Its sub-agent spend goes unlisted rather than over-listed.
const resumedSession = '                lastModelUsageReading: {},\n'
const modelUsageIncrement =
  '                            const resultModelUsage = modelUsageIncrement(modelUsageReading, session.lastModelUsageReading ?? {});\n'
if (patched.split(resumedSession).length !== 2 || patched.split(modelUsageIncrement).length !== 2)
  throw new Error('Expected one Claude model usage baseline.')
patched = patched
  .replace(
    resumedSession,
    '                lastModelUsageReading: creationOpts.resume !== undefined ? undefined : {},\n',
  )
  .replace(
    modelUsageIncrement,
    `                            const resumedModel = lastAssistantModel &&
                                (getMatchingModelUsage(message.modelUsage ?? {}, lastAssistantModel)?.key ?? lastAssistantModel);
                            const resultModelUsage = session.lastModelUsageReading === undefined
                                ? modelUsageIncrement(resumedModel ? normalizeModelUsage({ [resumedModel]: {
                                    inputTokens: message.usage.input_tokens,
                                    outputTokens: message.usage.output_tokens,
                                    cacheReadInputTokens: message.usage.cache_read_input_tokens,
                                    cacheCreationInputTokens: message.usage.cache_creation_input_tokens,
                                } }) : {}, {})
                                : modelUsageIncrement(modelUsageReading, session.lastModelUsageReading);
`,
  )
// Only user settings load; the working directory's CLAUDE.md is appended as text.
const instructionsAnchor =
  '        const permissionMode = resolvePermissionMode(settingsManager.getSettings().permissions?.defaultMode, this.logger);\n'
if (patched.split(instructionsAnchor).length !== 2)
  throw new Error('Expected one Claude system prompt handoff.')
patched = patched.replace(
  instructionsAnchor,
  `        systemPrompt = await nuphosWithProjectInstructions(systemPrompt, params.cwd);\n${instructionsAnchor}`,
)
// When Claude Code dies under the adapter (SIGABRT, OOM), the adapter deletes the
// session but keeps running. OpenAB judges an agent connection alive while its
// process runs, so it kept sending every later message to the deleted session.
// Exit instead: OpenAB keeps one adapter process per conversation, sees this one
// end, and the next message starts a fresh adapter that resumes the conversation
// through session/load. Exit after stdout drains, so the failed turn's error
// still reaches the gateway.
const processDied =
  '                delete this.sessions[params.sessionId];\n            }\n            else {\n                this.logger.error(`Session ${params.sessionId}: query stream error: ${message}`);'
if (patched.split(processDied).length !== 2)
  throw new Error('Expected one Claude process-death handoff.')
patched = patched.replace(
  processDied,
  processDied.replace(
    '                delete this.sessions[params.sessionId];\n',
    '                delete this.sessions[params.sessionId];\n                setImmediate(() => process.stdout.write("", () => process.exit(1)));\n',
  ),
)
// The turn's error names why Claude Code died (the memory limit, or its signal)
// instead of the adapter's generic "exited unexpectedly, start a new session".
const deathError =
  'failAllTurns(RequestError.internalError(undefined, "The Claude Agent process exited unexpectedly. Please start a new session."));'
if (patched.split(deathError).length !== 2)
  throw new Error('Expected one Claude process-death error.')
patched = patched.replace(
  deathError,
  'failAllTurns(RequestError.internalError(undefined, nuphosProcessDeathMessage("Claude Code", message.replace(/^Claude Code /, ""))));',
)
// On SIGTERM or a closed ACP connection (a runtime restart), the adapter tore each
// session down with cancel(), which interrupts Claude Code the way a user's Stop
// does: it recorded the running tool as "The user doesn't want to proceed … STOP"
// and "[Request interrupted by user for tool use]", and the resumed agent stopped
// for a user who never asked. Close the queries without interrupting; Claude Code
// then records the call as ended by the session, and the agent can retry it.
const dispose =
  '        await Promise.all(Object.keys(this.sessions).map((id) => this.teardownSession(id)));'
if (patched.split(dispose).length !== 2) throw new Error('Expected one Claude adapter dispose.')
patched = patched.replace(
  dispose,
  '        for (const session of Object.values(this.sessions)) this.closeQueryStream(session);',
)
const sessionHome = readFileSync(new URL('../session-home.mjs', import.meta.url), 'utf8')
const helper = readFileSync(new URL('../mcp-bridge-config.mjs', import.meta.url), 'utf8')
const instructions = readFileSync(new URL('./project-instructions.mjs', import.meta.url), 'utf8')
const processDeath = readFileSync(new URL('../process-death.mjs', import.meta.url), 'utf8')
const nativeQuestion = readFileSync(new URL('../native-question.mjs', import.meta.url), 'utf8')
patched = patchRuntimeDefaults(
  `${sessionHome}\n${helper}\n${instructions}\n${processDeath}\n${nativeQuestion}\n${patched}`,
  'Claude',
  installSessionModules(target),
)
// A live session keeps its query, and with it the HOME it started in, until its
// fingerprint changes. Make the session home part of it, so a load for another
// actor (a teammate, or automated work) recreates the query in that actor's home
// instead of running in the previous one with its CLI logins.
const fingerprint = '    return JSON.stringify({ cwd: params.cwd, mcpServers: servers });'
if (patched.split(fingerprint).length !== 2)
  throw new Error('Expected one Claude session fingerprint.')
patched = patched.replace(
  fingerprint,
  `    const home = nuphosSessionHomeEnv(params._meta?.claudeCode?.options?.env ?? {}).NUPHOS_SESSION_HOME;
    return JSON.stringify({ cwd: params.cwd, mcpServers: servers, home });`,
)
for (const method of ['loadSession', 'resumeSession']) {
  const start = patched.indexOf(`async nuphos_${method}(params, nuphosRestorePhase) {`)
  const end = patched.indexOf('\n    async ', start + 1)
  const body = patched.slice(start, end)
  const setup = '        const result = await this.getOrCreateSession(params);'
  if (start < 0 || end < 0 || body.split(setup).length !== 2)
    throw new Error(`Expected one Claude ${method} restoration handoff.`)
  let traced = body.replace(
    setup,
    `        nuphosRestorePhase('sdk-session');\n${setup}${method === 'resumeSession' ? "\n        nuphosRestorePhase('publish-state');" : ''}`,
  )
  if (method === 'loadSession') {
    const replay = '        await this.replaySessionHistory(params.sessionId);'
    if (traced.split(replay).length !== 2) throw new Error('Expected one Claude history replay.')
    traced = traced.replace(
      replay,
      `        nuphosRestorePhase('history-replay');\n${replay}\n        nuphosRestorePhase('publish-state');`,
    )
  }
  traced = traced.replace('{\n', "{\n        nuphosRestorePhase('provider-update');\n")
  patched = patched.slice(0, start) + traced + patched.slice(end)
}
writeFileSync(target, patchSkillsRefresh(patched, 'Claude'))
