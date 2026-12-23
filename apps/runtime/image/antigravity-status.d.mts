export const ANTIGRAVITY_STATUS_TIMEOUT_MS: number
export function antigravityStatus(
  executable?: string,
  env?: NodeJS.ProcessEnv,
): Promise<boolean | null>
