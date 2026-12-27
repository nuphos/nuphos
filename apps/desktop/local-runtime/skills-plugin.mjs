// Serialized into the adapter with `.toString()` beside `nuphosLocalSyncSkills`, which
// calls them, so each function must stay self-contained: no top-level imports and no
// references outside its own body.

// Whether a tree holds exactly the files of the revision recorded beside it. The
// revision is the backend's hash of the bundle's files (`revisionOf`), so a skill
// anyone added or changed after the sync, in a directory the agent can write to,
// fails it. A skill can carry hooks and allowed tools, so only such a tree is offered.
export async function nuphosSkillsTreeIntact(claudeDir) {
  const fs = await import('node:fs/promises')
  const path = await import('node:path')
  const { createHash } = await import('node:crypto')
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

// Claude Code runs on user settings only, and then registers no skill from the
// working directory or from an additional one. A plugin loads whatever the setting
// sources are, so the team's tree is offered as one, which names its skills
// `team:<skill>`. A plugin can also carry hooks and MCP servers, so the wrapper holds
// nothing but a manifest and a link to the skills, and each session gets a new one
// outside the workspace and the conversation's home. Claude Code reads plugin skills
// when the session starts, so a tree checked or fetched just now (`offer`) is what
// the session gets, and one that is neither is left out; a later change reaches it
// through `nuphosReloadSkillPlugins`, which takes the wrapper returned here.
//
// Personal skills are not offered this way. Claude Code keeps a plugin skill's
// content from the start of the session, so in a shared conversation a teammate's
// turn could still invoke the opener's personal skills after a refresh removed them
// from disk. They stay files in an additional directory, which the refresh does keep
// to the turn's own member.
// OpenAB runs one agent process per session, so a wrapper goes when its process
// exits, and one whose process is gone without that (killed, crashed) is swept by
// the next session to start.
export async function nuphosOfferTeamSkills(claudeOptions, teamClaude, offer, hiddenSkills) {
  const fs = await import('node:fs/promises')
  const path = await import('node:path')
  const os = await import('node:os')
  // The provider skills the backend names as unselected for this conversation.
  const hidden = new Set(String(hiddenSkills ?? '').split(','))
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
  const source = path.join(teamClaude, 'skills')
  const dir = path.join(plugins, 'team', 'skills')
  const revisionFile = path.join(teamClaude, '.skills-revision')

  claudeOptions.plugins = (claudeOptions.plugins ?? []).filter(
    (plugin) => !path.basename(path.dirname(plugin?.path ?? '')).startsWith(prefix),
  )
  if (!offer) return undefined
  await fs.mkdir(path.join(plugins, 'team', '.claude-plugin'), { recursive: true })
  await fs.writeFile(
    path.join(plugins, 'team', '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'team' }),
  )
  // One link per skill, leaving out the hidden ones. Windows refuses to make a
  // junction while another process has the new directory open (EBUSY), and that must
  // not cost the turn: the skill is then copied.
  const link = (name) =>
    fs
      .symlink(path.join(source, name), path.join(dir, name), 'junction')
      .catch(() => fs.cp(path.join(source, name), path.join(dir, name), { recursive: true }))

  await fs.mkdir(dir)
  for (const entry of await fs.readdir(source, { withFileTypes: true }).catch(() => []))
    if (entry.isDirectory() && !hidden.has(entry.name)) await link(entry.name)
  claudeOptions.plugins.push({ type: 'local', path: path.join(plugins, 'team') })

  return {
    dir,
    source,
    revisionFile,
    revision: (await fs.readFile(revisionFile, 'utf8').catch(() => '')).trim(),
    hidden,
    link,
    intact: () => nuphosSkillsTreeIntact(teamClaude),
  }
}
