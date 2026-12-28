// Where `mcode login` keeps its login and what makes it one. Nothing runs on import, so the
// Desktop and the CLI host can import it; minimax-login.mjs starts a login when it is run.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

// The CLI keeps one login per region: `en` for minimax.io, `cn` for minimax.cn.
const AUTH_DIRS = ['en', 'cn'].map((region) => `.minimax/auth/prod/${region}/mcode-public`)

/** Every region's state and token file, relative to the home. */
export const MINIMAX_LOGIN_FILES = AUTH_DIRS.flatMap((dir) => [
  `${dir}/auth-state.json`,
  `${dir}/auth.json`,
])

/** Whether `home` holds a login for either region. */
export async function minimaxHomeSignedIn(home) {
  const states = await Promise.all(
    AUTH_DIRS.map((dir) => readFile(join(home, dir, 'auth-state.json'), 'utf8').catch(() => '')),
  )

  return states.some(minimaxSignedIn)
}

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
