export const copilotDir: (home: string) => string
export const copilotConfigFile: (home: string) => string
export function copilotSignedIn(text: string): boolean
export function useFileTokenStore(home: string): Promise<void>
