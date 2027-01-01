import { nuphosReplyImages } from './reply-images.mjs'
import { nuphosSessionHomeEnv } from './session-home.mjs'

// Pull the team's skill bundle into the workspace, and the owner's personal skills into
// the conversation's own home.
//
// A provisioned pod gets its skills pushed by the reconciler, which nothing can do for
// a container Nuphos never created. The backend instead delivers a one-conversation URL
// and token in the session's own environment, so the runtime fetches its own bundle.
//
// A session waits for both fetches, so its first turn already has them. Later turns
// re-sync before each prompt, and the running agent reads the change from disk.
// A runtime that already holds the current bundle is answered 304 without a file being
// read (#1923), so the wait is one round trip. Never fatal either — skills are an
// enrichment, not a precondition. The script allows itself two minutes, so the timeout
// here is the real budget and the kill is what enforces it.
export async function nuphosSyncRuntimeSkills(params, run) {
  const env =
    params?._meta?.claudeCode?.options?.env ??
    params?._meta?.['ai.nuphos/codex']?.env ??
    params?._meta?.['ai.nuphos/session']?.env ??
    {}
  const url = env.NUPHOS_RUNTIME_SKILLS_URL
  const token = env.NUPHOS_RUNTIME_SKILLS_TOKEN

  // Both or nothing: a managed pod carries neither and must not be touched.
  if (typeof url !== 'string' || typeof token !== 'string' || !url || !token)
    return { synced: Promise.resolve(false) }
  const { spawn } = await import('node:child_process')
  const path = await import('node:path')
  const fs = await import('node:fs/promises')
  const os = await import('node:os')
  const { createHash } = await import('node:crypto')
  const sync = (extra, timeoutMs = run?.timeoutMs ?? 20_000, signal) =>
    new Promise((resolve) => {
      const child = spawn(run?.script ?? '/usr/local/bin/nuphos-sync-skills', {
        // The bundle credential is the only thing this child needs from us; it must not
        // inherit the agent's account or the runtime's transport keys.
        // Deliberately not NUPHOS_RUNTIME_WORKSPACE. The script mkdirs under it,
        // replaces files in it and recursively removes trees beneath it, so a path
        // chosen per session would be a write primitive pointed wherever the caller
        // liked. The image's own workspace is the script's default and the only one
        // a session can reach; an operator relocating it does so in the container's
        // environment, which this child does not inherit.
        env: {
          PATH: '/usr/local/bin:/usr/bin:/bin',
          HOME: '/home/node',
          NUPHOS_RUNTIME_SKILLS_URL: url,
          NUPHOS_RUNTIME_SKILLS_TOKEN: token,
          ...extra,
          ...(run?.env ?? {}),
        },
        stdio: ['ignore', 'ignore', 'ignore'],
        detached: process.platform !== 'win32',
      })
      const stop = () => {
        if (!child.pid) return
        try {
          // curl and jq are children of the script, so only the group going away
          // actually ends a fetch that has stopped making progress.
          if (process.platform === 'win32') child.kill('SIGKILL')
          else process.kill(-child.pid, 'SIGKILL')
        } catch {
          /* Already gone. */
        }
      }
      const timer = setTimeout(() => {
        unanswered = true
        stop()
      }, timeoutMs | 0)

      signal.addEventListener('abort', stop, { once: true })

      child.once('error', () => {
        clearTimeout(timer)
        resolve(false)
      })
      child.once('close', (code) => {
        clearTimeout(timer)
        resolve(code === 0)
      })
    })

  // The script's own default workspace; see the note on the child's environment above.
  const teamSkills = path.join(
    run?.env?.NUPHOS_RUNTIME_WORKSPACE ?? '/workspace',
    '.claude',
    'skills',
  )
  // Nothing reads the result past the wait, so a failure would otherwise vanish with it.
  const syncTeam = (timeoutMs, signal) =>
    sync(undefined, timeoutMs, signal).then((ok) => {
      if (!ok) process.stderr.write('runtime skills sync failed\n')

      return ok
    })
  // The owner's personal skills go to this conversation's own home and are offered to
  // Claude Code as an additional directory, so no other conversation on the runtime
  // loads them. The home is derived from the conversation id, never taken from the
  // session. Only Claude supplies the options that enable personal skills.
  const options = params?._meta?.claudeCode?.options
  const home = options ? (run?.sessionHome ?? nuphosSessionHomeEnv(env).HOME) : undefined

  // Storage that does not answer must not hold every prompt (#8716). After a sync that
  // ran out its time limit, the next prompt starts on the skills on disk and syncs behind its turn. The
  // prompt after that waits again, so a removed skill lasts one extra turn at most. A
  // sync nobody waits for is stopped, and has ended, before a newer one in this process
  // starts, so it never writes over the newer result.
  let failed = false
  // Set by a fetch that ran out its time limit. A quick error costs no wait.
  let unanswered = false
  let skipped = false
  const refresh = (clear, sync, { prompt, afterTurn } = {}) => {
    const previous = globalThis.nuphosSkillSync

    if (previous?.unawaited) previous.stop.abort()
    // Kept on each entry, so a sync that starts after this one waits for it too.
    const older = previous?.unawaited ? previous.done : previous?.older
    const stop = new AbortController()
    const entry = { stop, older, unawaited: afterTurn }
    let start

    // Resolves once it is known whether this caller waits.
    const started = new Promise((resolve) => (start = resolve))

    entry.done = (async () => {
      await older
      const found = await clear()
      // A member whose skills were just cleared waits for their own.
      const skip = Boolean(prompt) && failed && !skipped && !found?.switched

      if (prompt) skipped = skip
      if (skip) entry.unawaited = true
      start(skip)
      if (stop.signal.aborted) return
      unanswered = false
      await sync(found, stop.signal)
      if (!stop.signal.aborted) failed = unanswered
    })()
      .catch(() => {})
      .finally(() => start(false))
    globalThis.nuphosSkillSync = entry

    return started.then((skip) => (skip ? undefined : entry.done))
  }
  // A live session reads skill files as they change on disk, so a prompt re-syncs the
  // team bundle too (#3365): one round trip, answered 304 when nothing changed.
  if (!home) {
    let synced = false

    globalThis.nuphosRefreshSkills = async () => {
      let result = false

      await refresh(
        () => {},
        async (_, signal) => (result = await syncTeam(5_000, signal)),
        { prompt: true },
      )

      return result
    }
    await refresh(
      () => {},
      async (_, signal) => (synced = await syncTeam(undefined, signal)),
    )

    return { synced: Promise.resolve(synced) }
  }
  // Whether a tree holds exactly the files of the revision recorded beside it. The
  // revision is the backend's hash of the bundle's files (`revisionOf`), so a skill
  // anyone added or changed after the sync, in a directory the agent can write to,
  // fails it. A skill can carry hooks and allowed tools, so only such a tree is offered.
  const intact = async (claudeDir) => {
    const skillsDir = path.join(claudeDir, 'skills')
    const files = []
    const walk = async (dir, prefix) => {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const relative = prefix + entry.name

        if (entry.isDirectory()) await walk(path.join(dir, entry.name), `${relative}/`)
        else if (entry.isFile()) files.push(relative)
        else throw new Error(`Not a file: ${relative}`)
      }
    }

    try {
      await walk(skillsDir, '')
      if (!files.length) return true
      const revision = await fs.readFile(path.join(claudeDir, '.skills-revision'), 'utf8')
      const hash = createHash('sha256')

      for (const relative of files.sort()) {
        hash.update(`${relative}\0`)
        hash.update(`${(await fs.readFile(path.join(skillsDir, relative))).toString('base64')}\0`)
      }

      return hash.digest('hex') === revision.trim()
    } catch (error) {
      return error?.code === 'ENOENT' && !files.length
    }
  }
  const personal = path.join(home, 'personal-skills')
  const skills = path.join(personal, '.claude', 'skills')
  // Whose personal skills, if anyone's, can change between the turns of a live session.
  // OpenAB keeps the current turn's credential in its per-session directory, so this
  // runs again before every prompt and leaves the skills that credential allows, or
  // none. It reports whether the skills on disk changed.
  const revisionFile = path.join(path.join(personal, '.claude'), '.skills-revision')
  // Whose skills are on disk. Kept beside them rather than in this process, because a
  // reopened session finds whatever an earlier process left in this home.
  const holderFile = path.join(path.join(personal, '.claude'), '.skills-holder')
  const empty = async () => {
    for (const entry of await fs.readdir(skills).catch(() => []))
      await fs.rm(path.join(skills, entry), { recursive: true, force: true }).catch(() => {})
    await fs.rm(revisionFile, { force: true }).catch(() => {})
    await fs.rm(holderFile, { force: true }).catch(() => {})
  }
  // The part of the credential that says whose it is; the rest changes on every mint.
  const holder = (credential) => credential.split('.')[1] ?? ''
  const owner = () => fs.readFile(holderFile, 'utf8').catch(() => '')
  const credentialFor = async (atPrompt) => {
    const credentials = run?.credentialsDir ?? process.env.OPENAB_CREDENTIALS_DIR
    const refreshed = !credentials
      ? ''
      : await fs.readFile(path.join(credentials, 'NUPHOS_RUNTIME_SKILLS_TOKEN'), 'utf8').then(
          (value) => value.trim(),
          () => '',
        )
    const usable = refreshed && !/[\u0000-\u001f"\\]/u.test(refreshed)

    // Opening a session may use the credential the session came with. A prompt may
    // not: without this turn's own credential, nobody's personal skills are installed.
    // (With no credentials directory at all there is no per-turn credential to prefer;
    // OpenAB sets it for every session it runs.)
    return usable ? refreshed : atPrompt && credentials ? '' : token
  }
  // Local, and done before any fetch: another member's skills never wait for storage.
  const clearOthers = async (atPrompt) => {
    const credential = await credentialFor(atPrompt)
    const held = await owner()
    const switched = !credential || !holder(credential) || holder(credential) !== held

    if (switched) await empty()

    return { credential, switched: switched && Boolean(held) }
  }
  const syncPersonal = async ({ credential }, timeoutMs, signal) => {
    if (!credential) return true
    const env = {
      NUPHOS_RUNTIME_PERSONAL_SKILLS_DIR: personal,
      NUPHOS_RUNTIME_SKILLS_TOKEN: credential,
    }
    const ok = await sync(env, timeoutMs, signal)

    if (ok) {
      await fs.mkdir(path.dirname(holderFile), { recursive: true })
      await fs.writeFile(holderFile, holder(credential))
    }
    // A failed sync must not leave another member's skills in place.
    else if (holder(credential) !== (await owner())) await empty()

    return ok
  }
  const syncBoth = (found, timeoutMs, signal) =>
    Promise.all([
      syncTeam(timeoutMs, signal),
      syncPersonal(found, timeoutMs, signal).catch(() => false),
    ])

  // A prompt only syncs the skills on disk. The running session picks a change up
  // through its own file watcher, and a new process reads it on start. Rebuilding the
  // session here meant tearing it down before resuming it, and a failed resume left
  // the runtime holding a connection with no session (#2612).
  globalThis.nuphosRefreshSkills = () =>
    refresh(
      () => clearOthers(true),
      async (found, signal) => (await syncBoth(found, 5_000, signal)).every(Boolean),
      { prompt: true },
    )
  const checked = await intact(path.dirname(teamSkills))

  // A tree that fails the check is fetched in full, not confirmed by its revision.
  if (!checked)
    await fs.rm(path.join(path.dirname(teamSkills), '.skills-revision'), { force: true })
  let synced = false

  await refresh(
    () => clearOthers(false),
    async (found, signal) => {
      const [team, own] = await syncBoth(found, undefined, signal)

      synced = team

      return team && own
    },
  )

  // Present even when empty, so a skill synced for a later turn is picked up.
  await fs.mkdir(skills, { recursive: true })
  options.additionalDirectories = [
    ...(options.additionalDirectories ?? []).filter((dir) => dir !== personal),
    personal,
  ]
  // Claude Code runs on user settings only, and then registers no skill from the
  // working directory or from an additional one. A plugin loads whatever the setting
  // sources are, so the team's tree is offered as one, which names its skills
  // `team:<skill>`. A plugin can also carry hooks and MCP servers, so the wrapper holds
  // nothing but a manifest and a link to the skills, and each session gets a new one
  // outside the workspace and the conversation's home. Claude Code reads plugin skills
  // once, when the session starts, so a tree checked or fetched just now is what the
  // session gets, and one that is neither is left out.
  //
  // Personal skills are not offered this way. Claude Code keeps a plugin skill's
  // content from the start of the session, so in a shared conversation a teammate's
  // turn could still invoke the opener's personal skills after the refresh above
  // removed them from disk. They stay files in the additional directory, which the
  // refresh does keep to the turn's own member.
  // OpenAB runs one agent process per session, so a wrapper goes when its process
  // exits, and one whose process is gone without that (killed, crashed) is swept by
  // the next session to start.
  const hidden = new Set(String(env.NUPHOS_HIDDEN_SKILLS ?? '').split(','))
  const prefix = 'nuphos-skill-plugins-'

  for (const entry of await fs.readdir(os.tmpdir()).catch(() => [])) {
    const owner = Number(/^nuphos-skill-plugins-(\d+)-/u.exec(entry)?.[1])

    if (!owner || owner === process.pid) continue
    try {
      process.kill(owner, 0)
    } catch (error) {
      if (error?.code === 'ESRCH')
        await fs.rm(path.join(os.tmpdir(), entry), { recursive: true, force: true }).catch(() => {})
    }
  }
  const plugins = await fs.mkdtemp(path.join(os.tmpdir(), `${prefix}${process.pid}-`))
  const { rmSync } = await import('node:fs')

  process.once('exit', () => rmSync(plugins, { recursive: true, force: true }))
  const offered = checked || synced ? [['team', teamSkills]] : []

  for (const [name, tree] of offered) {
    await fs.mkdir(path.join(plugins, name, '.claude-plugin'), { recursive: true })
    await fs.writeFile(
      path.join(plugins, name, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name }),
    )
    // One link per skill, leaving out the provider skills the backend names as
    // unselected for this conversation (NUPHOS_HIDDEN_SKILLS).
    await fs.mkdir(path.join(plugins, name, 'skills'))
    for (const entry of await fs.readdir(tree, { withFileTypes: true }).catch(() => []))
      if (entry.isDirectory() && !hidden.has(entry.name))
        await fs.symlink(
          path.join(tree, entry.name),
          path.join(plugins, name, 'skills', entry.name),
          'junction',
        )
  }
  options.plugins = [
    ...(options.plugins ?? []).filter(
      (plugin) => !path.basename(path.dirname(plugin?.path ?? '')).startsWith(prefix),
    ),
    ...offered.map(([name]) => ({ type: 'local', path: path.join(plugins, name) })),
  ]

  return { synced: Promise.resolve(synced) }
}

// Run inside the native adapter once a session has discovered its controls,
// before OpenAB receives it or sends a prompt: on session/new, and again when a
// session is loaded or resumed. The backend sends the conversation's own
// settings (those it started with, then every change it confirmed), which the
// agent's restored state can lag: a change no turn followed is not on record.
export async function nuphosApplyRuntimeDefaults(agent, params, response) {
  const defaults = params._meta?.['ai.nuphos/runtimeDefaults']
  if (!defaults || Object.keys(defaults).length === 0) return response
  let options = response.configOptions
  const kindOf = (option) => {
    if (option.category === 'model' || option.id === 'model') return 'model'
    if (
      option.category === 'thought_level' ||
      ['reasoning_effort', 'effort', 'thinking'].includes(option.id)
    )
      return 'effort'
    if (['fast-mode', 'fast_mode', 'fast'].includes(option.id)) return 'fast'
    // The backend sends none: the shim does, for what a folder's settings choose.
    if (option.category === 'mode' || option.id === 'mode') return 'mode'
  }
  for (const kind of ['model', 'fast', 'effort', 'mode']) {
    const value = defaults[kind]
    if (value === undefined) continue
    const option = options?.find((entry) => kindOf(entry) === kind)
    // A value the agent does not offer (a model that lacks the saved effort, or an older
    // agent) or does not take leaves the session on the agent's own choice, new or
    // reopened alike: the session reports what it runs with. The ACP shim alone holds a
    // reopened session to a model that is gone, and sends it no prompt.
    if (!option?.options?.some((choice) => choice.value === value)) continue
    if (option.currentValue === value) continue
    try {
      const updated = await agent.setSessionConfigOption({
        sessionId: response.sessionId ?? params.sessionId,
        configId: option.id,
        value,
      })
      options = updated?.configOptions ?? options
    } catch {
      // Claude Code checks a model with the provider before switching to it. Failing the
      // session over that would fail every turn of the conversation.
      process.stderr.write(`runtime default not applied: ${kind}\n`)
    }
  }
  const model = options?.find((entry) => kindOf(entry) === 'model')
  return {
    ...response,
    configOptions: options,
    ...(response.models && model
      ? { models: { ...response.models, currentModelId: model.currentValue } }
      : {}),
  }
}

// One bounded snapshot per conversation, in its persistent CLI home. A killed
// adapter cannot report failure, so an unfinished phase is deliberately left
// as running rather than being mislabelled as a timeout or a successful restore.
export async function nuphosTraceRestore(params, operation, restore) {
  const env =
    params?._meta?.claudeCode?.options?.env ??
    params?._meta?.['ai.nuphos/codex']?.env ??
    params?._meta?.['ai.nuphos/session']?.env ??
    {}
  const sessionId = env.NUPHOS_SESSION_ID
  let record = () => {}
  // Do not log arbitrary metadata, native error messages, prompts, or credentials.
  if (typeof sessionId === 'string' && /^[\da-f-]{36}$/iu.test(sessionId)) {
    try {
      const fs = await import('node:fs')
      const { join } = await import('node:path')
      const { homedir } = await import('node:os')
      const { createHash, randomUUID } = await import('node:crypto')
      const dir = join(
        process.env.HOME || process.env.USERPROFILE || homedir(),
        '.nuphos',
        'session-homes',
        createHash('sha256').update(sessionId).digest('hex'),
      )
      const attemptId = randomUUID()
      const file = join(dir, 'session-restore.json')
      const temporary = join(dir, `.session-restore-${attemptId}.tmp`)
      const started = performance.now()
      const steps = []
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        fs.renameSync(file, join(dir, 'session-restore.previous.json'))
      } catch {
        /* First attempt or unavailable storage; stderr still works. */
      }
      record = (phase, status = 'running') => {
        const elapsedMs = Math.round(performance.now() - started)
        // Phase names are constants at the instrumented call sites.
        steps.push({ phase, elapsedMs })
        if (steps.length > 12) steps.shift()
        const snapshot = {
          event: 'agent.session.restore',
          sessionId,
          attemptId,
          operation,
          pid: process.pid,
          at: new Date().toISOString(),
          status,
          phase,
          elapsedMs,
          steps,
        }
        const line = `${JSON.stringify(snapshot)}\n`
        try {
          process.stderr.write(line)
        } catch {
          /* Diagnostics cannot fail a restore. */
        }
        try {
          fs.writeFileSync(temporary, line, { mode: 0o600 })
          fs.renameSync(temporary, file)
        } catch {
          try {
            fs.unlinkSync(temporary)
          } catch {
            /* Best effort only. */
          }
        }
      }
    } catch {
      /* A read-only home must not prevent session restoration. */
    }
  }
  let phase = 'skills-sync'
  const step = (next) => {
    phase = next
    record(phase)
  }
  step(phase)
  try {
    const result = await restore(step)
    record('complete', 'completed')
    return result
  } catch (error) {
    record(phase, 'failed')
    throw error
  }
}

// New sessions get their ID from the adapter. Restores can replay messages
// before returning, so install their stream handler before starting the replay.
export async function nuphosRunSession(agent, params, method, syncSkills) {
  if (method === 'newSession') {
    await syncSkills(params)
    const response = await agent.nuphos_newSession(params)
    const configured = await nuphosApplyRuntimeDefaults(agent, params, response)
    return nuphosReplyImages(agent, params, configured)
  }

  return nuphosTraceRestore(params, method, async (step) => {
    await syncSkills(params)
    step('adapter-restore')
    nuphosReplyImages(agent, params, { sessionId: params.sessionId })
    try {
      const response = await agent[`nuphos_${method}`](params, step)
      return await nuphosApplyRuntimeDefaults(agent, params, response)
    } finally {
      await agent.nuphosFlushReplyImages?.(params.sessionId)
    }
  })
}
