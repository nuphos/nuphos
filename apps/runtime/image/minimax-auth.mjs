// Where `mcode login` keeps its login and what makes it one. Nothing runs on import, so the
// Desktop and the CLI host can import it; minimax-login.mjs starts a login when it is run.
import { join } from 'node:path'

/** Where `mcode login --region global` keeps its login in `home`. */
export const minimaxAuthFile = (home) =>
  join(home, '.minimax', 'auth', 'prod', 'en', 'mcode-public', 'auth-state.json')

/**
 * Whether `auth-state.json`'s text is a login. The CLI writes the file while it waits too
 * (`authorizing`) and leaves it after a cancel; `authenticated` is its state for a login, and
 * `refreshing` one that is renewing its token. Its other states (`anonymous`, `expired`, `error`,
 * `logging_out`, ...) hold no usable login.
 */
export function minimaxSignedIn(text) {
  try {
    const { status } = JSON.parse(text)

    return status === 'authenticated' || status === 'refreshing'
  } catch {
    return false
  }
}
