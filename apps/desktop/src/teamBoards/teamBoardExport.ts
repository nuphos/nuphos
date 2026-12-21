// A Board (#5413) as the artifact export takes it: its page with the items it
// shows frozen in. A saved file has no host, so `window.nuphos.board` answers
// reads from that snapshot and refuses every write.
import type { TeamBoard, TeamBoardItem } from '../api/team-board-types.ts'
import type { ArtifactVersion } from '../components/agent/artifacts/artifactPayload.ts'

/** The `error.code` a write gets in a saved Board. */
export const TEAM_BOARD_EXPORT_READ_ONLY = 'read_only'

/**
 * A JavaScript literal of JSON text. Without `<`, `=` and `(`, nothing in it can end the
 * script or look like markup or CSS to the export, which rewrites both by pattern.
 */
function jsonLiteral(value: unknown): string {
  const escaped = { '<': '\\u003c', '=': '\\u003d', '(': '\\u0028' }

  return JSON.stringify(JSON.stringify(value)).replace(
    /[<=(]/g,
    (character) => escaped[character as keyof typeof escaped],
  )
}

/** The bridge of teamBoardSandbox.ts with no host behind it; kept ES5 and self-contained. */
function snapshotBridge(boardId: string, items: TeamBoardItem[], theme: 'light' | 'dark'): string {
  return `(function(){
var text=${jsonLiteral({ id: boardId, theme, items })},saved=JSON.parse(text);
function items(){return JSON.parse(text).items}
function fail(code,message){var err=new Error(message);err.code=code;return Promise.reject(err)}
function refuse(){return fail('${TEAM_BOARD_EXPORT_READ_ONLY}','This is a saved copy of the Board. Open it in Nuphos to change it.')}
function on(){return function(){}}
document.documentElement.dataset.theme=saved.theme;
window.nuphos=window.nuphos||{};
window.nuphos.board={id:saved.id,theme:saved.theme,onChange:on,onTheme:on,items:{
list:function(){return Promise.resolve(items())},
get:function(id){var found=items().filter(function(item){return item.id===id})[0];return found?Promise.resolve(found):fail('not_found','Item not found')},
create:refuse,update:refuse,remove:refuse}};
})();`
}

/** What `downloadArtifact` takes to save the Board as one HTML file named after its title. */
export function teamBoardExportVersion(
  board: Pick<TeamBoard, 'id' | 'title' | 'html'>,
  items: TeamBoardItem[],
  theme: 'light' | 'dark',
): ArtifactVersion {
  return {
    artifactId: `board-${board.id}`,
    toolCallId: `board-${board.id}`,
    version: 1,
    kind: 'html',
    title: board.title,
    content: `<script>${snapshotBridge(board.id, items, theme)}</script>${board.html}`,
  }
}
