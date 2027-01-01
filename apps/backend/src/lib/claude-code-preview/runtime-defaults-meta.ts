/** Model settings the runtime applies when it creates the session. */
export type RuntimeDefaults = { model?: string; fast?: string; effort?: string }

/** `defaults` is what the session runs, which may be a model it fell back to. */
export type RuntimeSettings = {
  defaults?: RuntimeDefaults
  /** The user's saved pick. OpenAB starts a session replacing a lost one on it. */
  replacementDefaults?: RuntimeDefaults
}

export function defaultsMeta({ defaults, replacementDefaults }: RuntimeSettings = {}) {
  return {
    ...(defaults ? { 'ai.nuphos/runtimeDefaults': defaults } : {}),
    ...(replacementDefaults ? { 'ai.nuphos/replacementDefaults': replacementDefaults } : {}),
  }
}
