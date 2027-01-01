// Where `mcode login` keeps its login and what makes it one. Nothing runs on import, so the
// Desktop and the CLI host can import it; minimax-login.mjs starts a login when it is run.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The CLI keeps one login per region: `en` for minimax.io, `cn` for minimax.cn.
const REGIONS = ['en', 'cn']
const authDir = (region) => `.minimax/auth/prod/${region}/mcode-public`
/** Where the CLI, and a sign-in from Nuphos, record the region last chosen. */
export const MINIMAX_REGION_FILE = '.minimax/preferences/mcode-region.json'

/** The login's files, relative to the home: what signing out removes. */
export const MINIMAX_LOGIN_FILES = [
  ...REGIONS.flatMap((region) => [
    `${authDir(region)}/auth-state.json`,
    `${authDir(region)}/auth.json`,
  ]),
  MINIMAX_REGION_FILE,
]

const read = (file) => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

const chosenRegion = (home) => {
  try {
    return JSON.parse(read(join(home, MINIMAX_REGION_FILE))).regions.prod
  } catch {
    return undefined
  }
}

export const minimaxRegionSignedIn = (home, region) =>
  minimaxSignedIn(read(join(home, authDir(region), 'auth-state.json')))

/**
 * The region `home` runs with: a signed-in one, the chosen one first. The CLI left to itself
 * can take a region with no login, by time zone, when both have a state file.
 */
export function minimaxRegion(home) {
  const signedIn = REGIONS.filter((region) => minimaxRegionSignedIn(home, region))
  const chosen = chosenRegion(home)

  return signedIn.includes(chosen) ? chosen : signedIn[0]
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
