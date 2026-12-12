/** Sign-outs ask at once (`recheck.ts`); the heartbeat catches expiry and any ask that was missed. */
const SIGN_IN_CHECK_MS = 5 * 60_000

/**
 * Checks what a tunnel signed in with when asked (`check`) and every few
 * minutes after it opened (`due`, on each heartbeat), and calls `signedOut` once it has ended.
 * A failed lookup is not a sign-out: the tunnel stays until a check says so.
 */
export function signInCheck(signedIn: (() => Promise<boolean>) | undefined, signedOut: () => void) {
  // Opening the tunnel just checked it.
  let checkedAt = Date.now()
  const check = () => {
    checkedAt = Date.now()
    void signedIn?.().then(
      (live) => live || signedOut(),
      () => {},
    )
  }

  return {
    check,
    due: () => {
      if (Date.now() - checkedAt >= SIGN_IN_CHECK_MS) check()
    },
  }
}
