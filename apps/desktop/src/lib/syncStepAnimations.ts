// The spinner and the turn shimmer both step 30 times a second, but each starts when its element
// mounts, so they tick on different refreshes and the window draws more than 30 frames a second.
// One shared start time puts their steps on the same frames.
export function syncStepAnimations(doc: Document = document): void {
  doc.addEventListener('animationstart', ({ animationName, target }) => {
    if (animationName !== 'spin' && animationName !== 'codex-shimmer') return
    for (const animation of (target as Element).getAnimations()) {
      if ((animation as CSSAnimation).animationName === animationName) animation.startTime = 0
    }
  })
}
