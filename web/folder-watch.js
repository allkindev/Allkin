/* ============================================================================
   The folder shown follows the disk (2026-12-17).
   ----------------------------------------------------------------------------
   A view that shows a folder says which (core.watchFolder); the server sends
   its new listing whenever something changes in it, whoever changed it
   (src/server/folder-watch.ts). One folder per page: a view shown takes the
   place of the one before; the right half of a split screen is a page of its
   own, with a folder of its own.

   A hidden page follows nothing: it is sent the listing when it comes back,
   like one whose connection was lost.

   Loaded after app.js, whose activity socket it speaks on.
   ========================================================================== */

/** { scope, path, onChange } of the view shown, or null. */
let folderWatched = null;

function sendFolderWatch(listing = false) {
  const ws = state.activityWs;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const ref = document.hidden ? null : folderWatched;
  ws.send(JSON.stringify({ type: "watch_folder", scope: ref?.scope ?? null, path: ref?.path ?? null, listing }));
}

/** Follows this folder — `path` as the routes of the files name it — until the
 *  returned function is called or another one is followed. `onChange` gets
 *  { listing }, what the route of the folder answers, or { gone: true }. */
function watchFolder(scope, path, onChange) {
  const mine = { scope, path, onChange };
  folderWatched = mine;
  sendFolderWatch();
  return () => {
    if (folderWatched !== mine) return;
    folderWatched = null;
    sendFolderWatch();
  };
}

/** The activity socket opened, again perhaps: what changed meanwhile comes. */
function folderWatchOnSocketOpen() {
  if (folderWatched) sendFolderWatch(true);
}

function folderWatchOnMessage(msg) {
  if (!folderWatched || msg.scope !== folderWatched.scope || msg.path !== folderWatched.path) return;
  folderWatched.onChange(msg.gone ? { gone: true } : { listing: msg.listing });
}

document.addEventListener("visibilitychange", () => {
  if (folderWatched) sendFolderWatch(true);
});
