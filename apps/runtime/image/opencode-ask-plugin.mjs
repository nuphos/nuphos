// OpenCode loads this itself (`openCodePermissions` names it) and calls `config` once it has
// merged its config layers. It may call every export, so the default one is the only one.
import { openCodeShellEnv, orderAskRules } from './opencode-session.mjs'

export default async () => ({
  config: async (config) => orderAskRules(config),
  'shell.env': async (_, output) => {
    Object.assign(output.env, openCodeShellEnv(process.env))
  },
})
