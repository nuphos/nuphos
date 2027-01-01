// Serialized into the adapter with `.toString()`, so it must stay self-contained:
// no top-level imports and no references outside its own body.
//
// A session waits for both fetches, bounded by their timeout, so its first turn already
// has them. Later turns re-sync before each prompt, and the running agent reads the
// change from disk. A runtime that already holds the current bundle is
// answered 304 without a file being read (#1923), so the wait is one round trip.
export async function nuphosLocalSyncSkills(params, options = {}) {
  const env =
    params?._meta?.claudeCode?.options?.env ??
    params?._meta?.['ai.nuphos/codex']?.env ??
    params?._meta?.['ai.nuphos/session']?.env ??
    {}
  const url = env.NUPHOS_RUNTIME_SKILLS_URL
  const token = env.NUPHOS_RUNTIME_SKILLS_TOKEN
  const workspace = options.workspace ?? process.env.NUPHOS_RUNTIME_WORKSPACE

  const none = { synced: Promise.resolve(false) }

  if (typeof url !== 'string' || typeof token !== 'string' || !url || !token || !workspace)
    return none
  if (!/^https?:\/\//u.test(url) || /[\u0000-\u001f"\\]/u.test(url + token)) return none
  const fs = await import('node:fs/promises')
  const path = await import('node:path')
  const { randomUUID } = await import('node:crypto')
  // The owner's personal skills go to this conversation's own home and are offered to
  // Claude Code as an additional directory, so no other conversation loads them.
  const claudeOptions = params?._meta?.claudeCode?.options
  const sessionHome = !claudeOptions
    ? undefined
    : (options.sessionHome ??
      (typeof nuphosSessionHomeEnv === 'function' ? nuphosSessionHomeEnv(env).HOME : undefined))
  const personal = sessionHome && path.join(sessionHome, 'personal-skills')
  const install = async (claudeDir, bundleUrl, shared, bearer, timeoutMs, signal) => {
    const skillsDir = path.join(claudeDir, 'skills')
    const revisionFile = path.join(claudeDir, '.skills-revision')
    const lockDir = path.join(claudeDir, '.skills-sync.lock')
    const readRevision = () =>
      fs.readFile(revisionFile, 'utf8').then(
        (value) => value.trim(),
        () => '',
      )
    const exists = (target) =>
      fs.lstat(target).then(
        () => true,
        () => false,
      )
    const safeRevision = /^[A-Za-z0-9._-]{1,128}$/u

    let limit

    try {
      await fs.mkdir(claudeDir, { recursive: true })
      const installed = await readRevision()
      const headers = { authorization: `Bearer ${bearer}` }

      if ((await exists(skillsDir)) && safeRevision.test(installed))
        headers['if-none-match'] = `"${installed}"`
      limit = AbortSignal.timeout(timeoutMs ?? options.timeoutMs ?? 20_000)
      const response = await fetch(bundleUrl, {
        headers,
        signal: AbortSignal.any([limit, signal]),
      })

      if (response.status === 304) return true
      if (!response.ok) return false
      const bundle = await response.json()

      if (!safeRevision.test(bundle?.revision ?? '') || !Array.isArray(bundle.files)) return false
      // A backend that predates personal skills answers with the team bundle.
      if (!shared && bundle.scope !== 'personal') return true
      const staging = path.join(claudeDir, `.skills-sync.${randomUUID()}`)

      await fs.mkdir(staging, { recursive: true })
      try {
        for (const file of bundle.files) {
          const relative = file?.path

          if (
            typeof relative !== 'string' ||
            !relative ||
            relative.startsWith('/') ||
            relative.includes('..') ||
            relative.includes('//') ||
            relative.includes('\\')
          )
            throw new Error(`unsafe runtime skill path: ${String(relative)}`)
          const destination = path.join(staging, relative)

          await fs.mkdir(path.dirname(destination), { recursive: true })
          await fs.writeFile(destination, Buffer.from(String(file.contentBase64 ?? ''), 'base64'), {
            mode: file.executable === true ? 0o755 : 0o644,
          })
        }

        const deadline = Date.now() + 30_000

        for (;;) {
          try {
            await fs.mkdir(lockDir)
            break
          } catch {
            const stale = await fs.stat(lockDir).then(
              (stat) => Date.now() - stat.mtimeMs > 120_000,
              () => false,
            )

            if (stale) await fs.rm(lockDir, { recursive: true, force: true })
            else if (signal.aborted || Date.now() > deadline) return false
            else await new Promise((resolve) => setTimeout(resolve, 200))
          }
        }
        try {
          if ((await exists(skillsDir)) && (await readRevision()) === bundle.revision) return true
          // Personal skills are replaced in place: a running Claude Code session watches
          // the directory it resolved at start and never follows a swapped symlink.
          if (!shared) {
            if ((await fs.lstat(skillsDir).catch(() => null))?.isSymbolicLink())
              await fs.rm(skillsDir, { force: true })
            await fs.mkdir(skillsDir, { recursive: true })
            // The marker goes first: a run cut off halfway must not leave a partial
            // tree that later runs take for the complete one.
            await fs.rm(revisionFile, { force: true })
            for (const entry of await fs.readdir(skillsDir))
              await fs.rm(path.join(skillsDir, entry), { recursive: true, force: true })
            await fs.cp(staging, skillsDir, { recursive: true })
            await fs.writeFile(`${revisionFile}.incoming`, bundle.revision)
            await fs.rename(`${revisionFile}.incoming`, revisionFile)

            return true
          }
          const tree = path.join(claudeDir, `skills.${bundle.revision}.${randomUUID().slice(0, 8)}`)

          await fs.rename(staging, tree)
          const current = await fs.lstat(skillsDir).catch(() => null)

          if (process.platform === 'win32' || (current && !current.isSymbolicLink())) {
            await fs.rm(skillsDir, { recursive: true, force: true })
          }
          if (process.platform === 'win32') await fs.rename(tree, skillsDir)
          else {
            const link = path.join(claudeDir, `.skills-link.${randomUUID()}`)

            await fs.symlink(path.basename(tree), link)
            await fs.rename(link, skillsDir)
          }
          if (process.platform !== 'win32') {
            const agentsDir = path.join(workspace, '.agents')

            await fs.mkdir(agentsDir, { recursive: true })
            if (!(await exists(path.join(agentsDir, 'skills'))))
              await fs.symlink(path.join('..', '.claude', 'skills'), path.join(agentsDir, 'skills'))
          }
          const settings = path.join(skillsDir, '_runtime', 'settings.json')

          // Only the team bundle reaches this point, so a personal skill cannot
          // become agent settings.
          if (await exists(settings)) {
            const incoming = path.join(claudeDir, '.settings.json.incoming')

            await fs.copyFile(settings, incoming)
            await fs.rename(incoming, path.join(claudeDir, 'settings.json'))
          }
          await fs.writeFile(`${revisionFile}.incoming`, bundle.revision)
          await fs.rename(`${revisionFile}.incoming`, revisionFile)
          for (const entry of await fs.readdir(claudeDir)) {
            if (entry.startsWith('skills.') && entry !== path.basename(tree))
              await fs.rm(path.join(claudeDir, entry), { recursive: true, force: true })
          }
        } finally {
          await fs.rm(lockDir, { recursive: true, force: true })
        }

        return true
      } finally {
        await fs.rm(staging, { recursive: true, force: true })
      }
    } catch {
      if (limit?.aborted) unanswered = true

      return false
    }
  }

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
  const teamClaude = path.join(workspace, '.claude')

  // A live session reads skill files as they change on disk, so a prompt re-syncs the
  // team bundle too (#3365): one round trip, answered 304 when nothing changed.
  const syncTeam = (timeoutMs, signal) => install(teamClaude, url, true, token, timeoutMs, signal)

  if (!personal) {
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
  const personalClaude = path.join(personal, '.claude')
  const personalSkills = path.join(personalClaude, 'skills')
  // Whose personal skills, if anyone's, can change between the turns of a live session.
  // OpenAB keeps the current turn's credential in its per-session directory, so this
  // runs again before every prompt and leaves the skills that credential allows, or
  // none.
  const revisionFile = path.join(personalClaude, '.skills-revision')
  // Whose skills are on disk. Kept beside them rather than in this process, because a
  // reopened session finds whatever an earlier process left in this home.
  const holderFile = path.join(personalClaude, '.skills-holder')
  const empty = async () => {
    for (const entry of await fs.readdir(personalSkills).catch(() => []))
      await fs
        .rm(path.join(personalSkills, entry), { recursive: true, force: true })
        .catch(() => {})
    await fs.rm(revisionFile, { force: true }).catch(() => {})
    await fs.rm(holderFile, { force: true }).catch(() => {})
  }
  // The part of the credential that says whose it is; the rest changes on every mint.
  const holder = (credential) => credential.split('.')[1] ?? ''
  const owner = () => fs.readFile(holderFile, 'utf8').catch(() => '')
  const credentialFor = async (atPrompt) => {
    const credentials = options?.credentialsDir ?? process.env.OPENAB_CREDENTIALS_DIR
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
    const bundle = `${url}?scope=personal`
    const ok = await install(personalClaude, bundle, false, credential, timeoutMs, signal)

    if (ok) await fs.writeFile(holderFile, holder(credential))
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
  // through its own file watcher (the personal tree is replaced in place for that), and
  // a new process reads it on start. Rebuilding the session here meant tearing it down
  // and resuming it, and a new conversation's first turn has nothing saved to resume:
  // the turn failed with -32002 and every later one with "Session not found". The
  // runtime image dropped the same rebuild in #2618.
  // A team skill that changed reaches the session too (nuphosReloadSkillPlugins).
  let plugin
  globalThis.nuphosRefreshSkills = async (agent, params, afterTurn) => {
    let reload

    // The reload is not part of the sync: a newer one waits for the files only.
    await refresh(
      () => clearOthers(true),
      async (found, signal) => {
        const [team, own] = await syncBoth(found, 5_000, signal)

        if (team)
          reload = nuphosReloadSkillPlugins(agent, params?.sessionId, plugin, {
            attempts: afterTurn ? 5 : 1,
          }).catch(() => false)

        return team && own
      },
      { prompt: !afterTurn, afterTurn },
    )

    return (await reload) ?? false
  }
  const checked = await nuphosSkillsTreeIntact(teamClaude)

  // A tree that fails the check is fetched in full, not confirmed by its revision.
  if (!checked) await fs.rm(path.join(teamClaude, '.skills-revision'), { force: true })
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
  await fs.mkdir(personalSkills, { recursive: true })
  claudeOptions.additionalDirectories = [
    ...(claudeOptions.additionalDirectories ?? []).filter((dir) => dir !== personal),
    personal,
  ]
  // The team's skills, as a plugin of this session's own (skills-plugin.mjs).
  plugin = await nuphosOfferTeamSkills(
    claudeOptions,
    teamClaude,
    checked || synced,
    env.NUPHOS_HIDDEN_SKILLS,
  )

  return { synced: Promise.resolve(synced) }
}
