import type { CliLoginProvider } from './device-types.ts'

/** The agents a custom provider can stand in for: the CLI sign-ins, OpenCode and Antigravity. */
export type CustomProviderAgent = CliLoginProvider | 'opencode' | 'antigravity'
/**
 * `azure`: an Azure OpenAI resource at `https://<resource>.openai.azure.com`; Codex and OpenCode.
 * `google-cloud`: Antigravity on a Google Cloud project, with this computer's gcloud sign-in.
 */
export type CustomProviderSaved = {
  baseUrl: string
  models: string[]
  type?: 'azure' | 'google-cloud'
  project?: string
  location?: string
}
/** The one saved on another computer, which says whether it still holds the key. */
export type RemoteCustomProvider = CustomProviderSaved & { hasKey: boolean }
/** What Save and Test connection send; no key keeps the stored one. */
export type CustomProviderInput = CustomProviderSaved & { apiKey?: string }

/** One test request to a custom provider (custom-provider.ts in the main process). */
export type CustomProviderCheck =
  | { host: string; reached: false }
  | {
      host: string
      reached: true
      ms: number
      failure?: { reason: 'key' | 'api' | 'redirect'; request: string }
      models?: { answered: number; total: number }
    }
