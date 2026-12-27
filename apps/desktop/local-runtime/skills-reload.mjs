// Serialized into the adapter with `.toString()`, so it must stay self-contained:
// no top-level imports and no references outside its own body.
//
// Claude Code reads plugin skills once, when a session starts, and a session's
// wrapper links only the team skills there were then. A skill added, changed or
// removed while the conversation runs (skill_create, or a teammate's edit) reached
// the disk with the next sync but neither ran nor showed in the composer's `/` menu
// until a new conversation. So after a sync this relinks the wrapper to the tree
// and, when its revision moved, has the session reload its plugins and list its
// commands again (ACP `available_commands_update`).
//
// `plugin` is the session's wrapper: `dir` its skills links, `link` what makes one, `source` the team tree,
// `hidden` the skills left out, `revision` the one it offers, `intact` the check
// that the tree holds exactly that revision's files. A tree that fails the check is
// not reloaded: a skill can carry hooks and allowed tools. A busy session reloads
// nothing; the next sync tries again. Resolves true once a reload was served.
export async function nuphosReloadSkillPlugins(agent, sessionId, plugin, options = {}) {
  if (!plugin || !sessionId) return false
  if (plugin.reloading) return plugin.reloading
  const run = async () => {
    const fs = await import('node:fs/promises')
    const path = await import('node:path')
    const revision = await fs
      .readFile(plugin.revisionFile, 'utf8')
      .then((value) => value.trim())
      .catch(() => '')

    if (!revision || revision === plugin.revision) return false
    const query = agent?.sessions?.[sessionId]?.query

    if (typeof query?.reloadPlugins !== 'function') return false
    if (!(await plugin.intact())) return false
    const wanted = new Set(
      (await fs.readdir(plugin.source, { withFileTypes: true }).catch(() => []))
        .filter((entry) => entry.isDirectory() && !plugin.hidden.has(entry.name))
        .map((entry) => entry.name),
    )

    // Every skill is linked again, so one that had to be copied is not left stale.
    for (const name of await fs.readdir(plugin.dir).catch(() => []))
      await fs.rm(path.join(plugin.dir, name), { recursive: true, force: true })
    for (const name of wanted) await plugin.link(name)
    const attempts = options.attempts ?? 1

    for (let attempt = 1; ; attempt += 1) {
      try {
        await query.reloadPlugins({ refuseIfBusy: true })
        break
      } catch {
        // A turn that just settled may still be ending.
        if (attempt >= attempts) return false
        await new Promise((resolve) => setTimeout(resolve, options.retryMs ?? 1_000))
      }
    }
    plugin.revision = revision
    await agent.sendAvailableCommandsUpdate?.(sessionId)

    return true
  }

  plugin.reloading = run()
    .catch(() => false)
    .finally(() => {
      plugin.reloading = undefined
    })

  return plugin.reloading
}
