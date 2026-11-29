export type FigmaIntegration = {
  id: string
  label: string
  // The Figma account the Composio OAuth grant resolved to.
  handle: string
  email: string | null
  authorizedBy: string
  createdAt?: string
}

export type FigmaBindResult = { bindingId: string; teamId: string; accountName: string }
