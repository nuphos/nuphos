/** What an agent reading a chat is told about the artifacts on a post. */
export function artifactNotes(parts: readonly unknown[] | undefined): string[] {
  return (parts ?? []).flatMap((part) => {
    const { type, input } = part as { type?: unknown; input?: unknown }
    const { artifactId, title } = (input ?? {}) as { artifactId?: unknown; title?: unknown }

    return type === 'tool-render_artifact'
      ? [`[Artifact "${String(title)}" (${String(artifactId)})]`]
      : []
  })
}
