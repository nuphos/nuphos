export const MINIMAX_REGION_FILE: string
export const MINIMAX_LOGIN_FILES: readonly string[]
export function minimaxRegionSignedIn(home: string, region: 'en' | 'cn'): boolean
export function minimaxRegion(home: string): 'en' | 'cn' | undefined
export function minimaxSignedIn(text: string): boolean
