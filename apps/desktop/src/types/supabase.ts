export type SupabaseIntegration = {
  id: string
  label: string
  // The Supabase account the Composio OAuth grant resolved to.
  handle: string
  email: string | null
  authorizedBy: string
  writeEnabled?: boolean
  createdAt?: string
}

export type SupabaseBindResult = { bindingId: string; teamId: string; accountName: string }
