// codex-acp 1.1.4 has no session-scoped instructions/environment extension.
// Patch the three config handoffs, and release the thread before a load or
// resume so its config applies, in the locked upstream bundle. Fail
// the build if its bytes change, so adapter upgrades require a reviewed port.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import {
  installSessionModules,
  patchRuntimeDefaults,
  patchSkillsRefresh,
  verifyAdapterBundle,
} from '../patch-session.mjs'

import { patchCodexUserInput } from './ask-user-input.mjs'
import { patchCodexTurnUsage } from './turn-usage.mjs'
import { patchCodexUltrafast } from './ultrafast.mjs'

export function patchAdapter(source, helper, runtime) {
  const sessionHome = readFileSync(new URL('../session-home.mjs', import.meta.url), 'utf8')
  helper = helper.replace("import { nuphosSessionHomeEnv } from '../session-home.mjs'", '')
  verifyAdapterBundle(
    source,
    'Codex',
    '7534a0ad3cc4c9affd0b2da5007fa53ea0f1d6fcd71b2c5ef202e2056a976a97',
  )
  const pattern =
    /config: await this\.createSessionConfig\(request\.cwd, additionalDirectories, request\.mcpServers( \?\? \[\])?\),/g
  let count = 0
  const patched = source.replace(pattern, (_, fallback = '') => {
    count++
    return `config: await nuphosWithProjectFolder(this.codexClient, nuphosCodexSessionConfig(await this.createSessionConfig(request.cwd, additionalDirectories, nuphosBridgeMcpServers(request.mcpServers${fallback})), request._meta), request.cwd),`
  })
  if (count !== 3) throw new Error('Expected exactly three Codex session config handoffs.')

  const steering = readFileSync(new URL('./steering.mjs', import.meta.url), 'utf8').replace(
    'export async function',
    'async function',
  )
  const mcpBridge = readFileSync(
    new URL('../mcp-bridge-config.mjs', import.meta.url),
    'utf8',
  ).replaceAll('export function', 'function')
  const routeAnchor =
    '.onRequest(GOAL_CONTROL_METHOD, goalControlParamsParser, (ctx) => getAgent().extMethod(GOAL_CONTROL_METHOD, ctx.params))'
  const initializeAnchor = '      authMethods: getCodexAuthMethods(_params.clientCapabilities)'
  if (patched.split(routeAnchor).length !== 2 || patched.split(initializeAnchor).length !== 2)
    throw new Error('Expected Codex steering route and capability handoffs')
  const withSteering = patched
    .replace(
      routeAnchor,
      routeAnchor +
        '.onRequest("_session/steering", { parse: (params) => params }, (ctx) => nuphosSteerCodex(getAgent(), ctx.params, buildPromptItems))',
    )
    .replace(
      initializeAnchor,
      '      _meta: { steering: { supported: true } },\n' + initializeAnchor,
    )

  // A teammate's load must reach a thread this process already holds; see
  // nuphosReleaseMovedThread. New threads record the home they started in.
  const resumeCall = '    const response = await this.codexClient.threadResume({'
  const startCall = '    const response = await this.codexClient.threadStart({'
  const startAnchor =
    '      cwd: request.cwd\n    });\n    const codexModels = await this.fetchAvailableModels();\n    if (codexModels.length === 0) {'
  if (
    withSteering.split(resumeCall).length !== 3 ||
    withSteering.split(startCall).length !== 2 ||
    withSteering.split(startAnchor).length !== 2
  )
    throw new Error('Expected Codex start, load and resume thread handoffs')
  // thread/resume already returns populated turns. Reading the same history
  // again can exhaust the load deadline for image-heavy conversations.
  const historyRead = `    const historyResponse = await this.codexClient.threadRead({
      threadId: response.thread.id,
      includeTurns: true
    });`
  const historyResult = '      thread: historyResponse.thread,'
  if (
    withSteering.split(historyRead).length !== 2 ||
    withSteering.split(historyResult).length !== 2
  )
    throw new Error('Expected one Codex load history read and result handoff')
  // A resume discards the history thread/resume returns. A long one in a single
  // response line outgrows the longest string Node can read.
  const resumeEnd =
    '      threadId: request.sessionId\n    });\n    onSubscribed?.();\n    const codexModels'
  if (withSteering.split(resumeEnd).length !== 2)
    throw new Error('Expected one Codex resume without a history read')
  const resubscribing = withSteering
    .replace(
      resumeEnd,
      resumeEnd.replace('request.sessionId\n', 'request.sessionId,\n      excludeTurns: true\n'),
    )
    .replace(historyRead, '')
    .replace(historyResult, '      thread: response.thread,')
    .replaceAll(
      resumeCall,
      '    await nuphosReleaseMovedThread(this.codexClient, request.sessionId, request._meta);\n' +
        resumeCall,
    )
    .replace(
      startAnchor,
      startAnchor.replace(
        '    });\n',
        '    });\n    nuphosRememberThreadHome(response.thread.id, request._meta);\n',
      ),
    )

  const processDeath = readFileSync(new URL('../process-death.mjs', import.meta.url), 'utf8')
  const codexDeath = readFileSync(new URL('./process-death.mjs', import.meta.url), 'utf8')
  const restoreHistory = readFileSync(
    new URL('./restore-history.mjs', import.meta.url),
    'utf8',
  ).replaceAll('export function', 'function')
  const readerStart = 'function createJSONRPCReader(readable) {\n  return {\n    listen(callback) {'
  const readerEnd = '\n    onError: new import_node.Emitter().event,'
  const start = resubscribing.indexOf(readerStart)
  const end = resubscribing.indexOf(readerEnd, start)
  const fallback = '    const record2 = parseJsonRecord(line);'
  if (start < 0 || end < 0 || resubscribing.split(fallback).length !== 2)
    throw new Error('Expected Codex JSON reader and history fallback handoffs')
  const withRestore = (
    resubscribing.slice(0, start) +
    readerStart +
    '\n      return nuphosListenJsonLines(readable, callback);\n    },' +
    resubscribing.slice(end)
  )
    .replace(
      '      thread: response.thread,',
      '      thread: nuphosOmitRestoreImages(response.thread),',
    )
    .replace(fallback, '    const record2 = nuphosOmitRestoreImages(parseJsonRecord(line));')

  // When App Server dies, upstream only disposes its connection: the turn waits
  // for a turn/completed that never comes and the adapter keeps running, so
  // OpenAB keeps routing to a dead session. Fail the turn with the cause and
  // exit, as the Claude adapter does; the next message resumes the session.
  // A write to a dying App Server fails with EPIPE before its exit arrives;
  // ignore it, or Node throws it and the adapter dies without the cause. Only
  // the exit is a death signal: a stdin error alone fails nothing.
  const exitHandler = '  codex.on("exit", (_) => {\n    connection.dispose();\n'
  const turnWait =
    '  async awaitTurnCompleted(threadId, turnId) {\n    return await new Promise((resolve) => {\n      const threadResolvers = this.getOrCreatePendingTurnCompletionResolvers(threadId);\n      threadResolvers.set(turnId, resolve);\n    });'
  if (withRestore.split(exitHandler).length !== 2 || withRestore.split(turnWait).length !== 2)
    throw new Error('Expected one Codex exit handler and turn completion wait')
  const withDeath = withRestore
    .replace(
      exitHandler,
      '  codex.stdin.on("error", () => {});\n  codex.on("exit", (code, signal) => {\n    connection.dispose();\n    if (!codex.killed) nuphosCodexDied(code, signal);\n',
    )
    .replace(
      turnWait,
      turnWait
        .replace('await new Promise(', 'await Promise.race([nuphosCodexDeath, new Promise(')
        .replace(/\}\);$/, '})]);'),
    )
  // App Server warns in chat once per process when a batch of its own
  // diagnostic logs fails to reach SQLite. The turn is unaffected and the advice
  // (/feedback, codex doctor) does not apply in Nuphos, so keep it out of chat.
  // It also warns when its WebSocket fails and it carries on over HTTPS. As
  // message text that line reads as the reply of a turn that says nothing else.
  const warning = '  createWarningEvent(event) {\n'
  if (withDeath.split(warning).length !== 2)
    throw new Error('Expected one Codex warning event handler')
  const quiet = withDeath.replace(
    warning,
    warning +
      "    if (/^(Codex couldn't save diagnostic logs|Falling back from WebSockets )/.test(event.message)) return null;\n",
  )
  // Windows stderr is in the system code page; see stderr-tail.mjs.
  const stderrTail =
    '  let stderr = "";\n  codexConnection.process.stderr.addListener("data", (data) => {\n    stderr = (stderr + data.toString()).slice(-maxStderrTailChars);\n  });\n'
  const stderrRead = ', () => codexConnection.process.exitCode, () => stderr);'
  if (quiet.split(stderrTail).length !== 2 || quiet.split(stderrRead).length !== 2)
    throw new Error('Expected one Codex stderr tail and reader')
  const decoded = quiet
    .replace(
      stderrTail,
      '  const stderr = nuphosStderrTail(maxStderrTailChars);\n  codexConnection.onStderr(stderr.push);\n',
    )
    .replace(stderrRead, stderrRead.replace('() => stderr)', 'stderr.text)'))
  // The folders are untrusted for the whole process too; see nuphosAppServer.
  const marks = [
    [
      'function startCodexConnection(codexPath, env) {',
      '(codexPath, env)',
      '(codexPath, env, args = [])',
    ],
    [
      'spawn(`"${codexPath}" app-server`, {',
      '`"${codexPath}" app-server`',
      'nuphosAppServerLine(codexPath, args)',
    ],
    ['spawn(codexPath, ["app-server"], {', '"app-server"', '"app-server", ...args'],
    ['[bundledCodexPath, "app-server"]', '"app-server"', '"app-server", ...args'],
    ['\nfunction startAcpServer() {', 'function', 'async function'],
    [
      '  const codexConnection = startCodexConnection(codexPath);\n  const maxStderrTailChars',
      'startCodexConnection(codexPath)',
      'nuphosAppServer((args) => startCodexConnection(codexPath, void 0, args), await nuphosFolderSpellings(process.cwd()))',
    ],
  ]
  const covered = marks.reduce((text, [anchor, from, to]) => {
    if (text.split(anchor).length !== 2) throw new Error(`Expected one Codex start: ${anchor}`)

    return text.replace(anchor, () => anchor.replace(from, () => to))
  }, decoded)
  // A prompt can carry changed standing instructions; see nuphosInjectInstructions.
  const turn = '    return await this.codexClient.runTurn({'
  if (covered.split(turn).length !== 2) throw new Error('Expected one Codex turn start')
  const instructed = covered.replace(
    turn,
    '    await nuphosInjectInstructions(this.codexClient, request);\n' + turn,
  )
  // Codex never completes a web search whose model stream dropped, and does not
  // always say that it retried. End what is still open when the turn completes.
  const searchStart = '        return createWebSearchStartUpdate(event.item);'
  const searchEnd = '        return createWebSearchCompleteUpdate(event.item);'
  const notified = '    const updateEvent = await this.createUpdateEvent(notification);\n'
  if ([searchStart, searchEnd, notified].some((part) => instructed.split(part).length !== 2))
    throw new Error('Expected one Codex web search start, completion and notification handler')
  const searching = instructed
    .replace(searchStart, '        this.openWebSearches.add(event.item.id);\n' + searchStart)
    .replace(searchEnd, '        this.openWebSearches.delete(event.item.id);\n' + searchEnd)
    .replace(
      notified,
      `    if (notification.method === "turn/completed") {
      for (const toolCallId of this.openWebSearches)
        await session.update({ sessionUpdate: "tool_call_update", toolCallId, status: "failed", rawOutput: "This search did not finish." });
      this.openWebSearches.clear();
    }
` + notified,
    )
    .replace(
      '  activeImageGenerationItems = ',
      '  openWebSearches = /* @__PURE__ */ new Set();\n  activeImageGenerationItems = ',
    )
  // See nuphosRefuseConfiguredServers.
  const servers = '    if (mcpServers.length === 0) {\n      return configWithWorkspaceRoots;\n'
  if (searching.split(servers).length !== 2)
    throw new Error('Expected one Codex session MCP server list')
  // A name in the folder's own configuration must not leave out a session server either.
  const configured = 'this.codexClient.configRead({ includeLayers: true, cwd: projectPath })'
  if (searching.split(configured).length !== 2)
    throw new Error('Expected one Codex configured MCP server read')
  const reserved = searching
    .replace(configured, 'this.codexClient.configRead({ includeLayers: true })')
    .replace(servers, '    await nuphosRefuseConfiguredServers(this.codexClient);\n' + servers)
  // request_user_input asks through Nuphos; see native-question.mjs.
  const asking = patchCodexTurnUsage(patchCodexUltrafast(patchCodexUserInput(reserved)))
  const stderrTailModule = readFileSync(
    new URL('./stderr-tail.mjs', import.meta.url),
    'utf8',
  ).replaceAll(/^export /gmu, '')
  const projectFolder = readFileSync(
    new URL('./project-folder.mjs', import.meta.url),
    'utf8',
  ).replaceAll(/^export /gmu, '')
  const appServer = readFileSync(new URL('./app-server.mjs', import.meta.url), 'utf8').replaceAll(
    /^export /gmu,
    '',
  )
  const nativeQuestion = readFileSync(
    new URL('../native-question.mjs', import.meta.url),
    'utf8',
  ).replaceAll(/^export /gmu, '')

  // The upstream adapter hardcodes a speed multiplier that newer models do
  // not share. Preserve the usage tradeoff without claiming a fixed speed.
  return patchSkillsRefresh(
    patchRuntimeDefaults(
      asking
        .replace(
          'var FAST_MODE_DESCRIPTION = "1.5x speed, increased usage";',
          'var FAST_MODE_DESCRIPTION = "Faster responses, increased usage";',
        )
        .replace(
          '// src/index.ts',
          `${restoreHistory}\n${sessionHome}\n${processDeath}\n${codexDeath}\n${stderrTailModule}\n${projectFolder}\n${appServer}\n${helper}\n${steering}\n${mcpBridge}\n${nativeQuestion}\n// src/index.ts`,
        ),
      'Codex',
      runtime,
    ),
    'Codex',
  )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const target = process.argv[2]
  const helper = readFileSync(new URL('./session-config.mjs', import.meta.url), 'utf8')
  writeFileSync(
    target,
    patchAdapter(readFileSync(target, 'utf8'), helper, installSessionModules(target)),
  )
}
