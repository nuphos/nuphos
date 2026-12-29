export type DshLoginMethod = 'api-key' | 'account' | 'opencode-go'
export const DSH_PROFILE_PATCH: string
export const PROFILE_PATCHES: Readonly<Record<DshLoginMethod, string>>
export function customProfilePatch(provider: string, profile: object, model: string): string
export function setDefaultProvider(dshHome: string, method: DshLoginMethod): void
export function dshCredentialKeys(text: string): { refs: Set<string>; records: Set<string> }
export function dshLoginMethod(text: string): DshLoginMethod | undefined
export function dshProfileMethod(
  patch: string | null | undefined,
): DshLoginMethod | 'custom' | undefined
export function dshSignedIn(credentials: string, patch: string | null | undefined): boolean
