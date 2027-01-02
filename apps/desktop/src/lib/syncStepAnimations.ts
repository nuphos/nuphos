const STEPPED = new Set(['spin', 'codex-shimmer'])

// The spinner and the turn shimmer both step 15 times a second, but each starts when its element
// mounts, so they tick on different refreshes and the window draws more than 15 frames a second.
// One shared start time puts their steps on the same frames.
export function syncStepAnimations(doc: Document = document): void {
  let queued = false

  const sync = () => {
    queued = false

    for (const animation of doc.getAnimations()) {
      const { animationName } = animation as CSSAnimation

      if (STEPPED.has(animationName) && animation.startTime !== 0) animation.startTime = 0
    }
  }

  // Once per frame: a pass per event gets slow when many spinners mount together.
  doc.addEventListener('animationstart', ({ animationName }) => {
    if (queued || !STEPPED.has(animationName)) return
    queued = true
    requestAnimationFrame(sync)
  })
}
