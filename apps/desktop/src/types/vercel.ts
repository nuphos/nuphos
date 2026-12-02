export type VercelIntegration = {
  id: string
  label: string
  // The Vercel account the Composio OAuth grant resolved to.
  handle: string
  email: string | null
  authorizedBy: string
  createdAt?: string
}

export type VercelBindResult = { bindingId: string; teamId: string; accountName: string }
