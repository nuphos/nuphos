const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

/** Escape the title before embedding it in a blank board's HTML document. */
function escape(text: string) {
  return text.replace(/[&<>"']/g, (char) => ENTITIES[char])
}

/**
 * What the Boards API is given for a blank board: `title`, and the page it
 * starts life with.
 */
export function newTeamBoardInput(name: string, hint: string) {
  const title = escape(name.trim())

  return {
    title: name.trim(),
    html: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body><main class="nu-page"><h1 class="nu-title">${title}</h1><p class="nu-muted">${escape(hint)}</p></main></body></html>`,
  }
}
