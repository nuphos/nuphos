export type CanvaIntegration = {
  id: string
  label: string
  // The Canva account the Composio OAuth grant resolved to.
  handle: string
  email: string | null
  authorizedBy: string
  createdAt?: string
}

export type CanvaBindResult = { bindingId: string; teamId: string; accountName: string }
