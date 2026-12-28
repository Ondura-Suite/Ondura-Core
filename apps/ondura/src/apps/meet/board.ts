// The whiteboard beside a call, as in the server's web app: whoever opens
// it first makes a board in their own files (folder "Whiteboards") and
// shares an edit link with the call; everyone opens it through that link.
// Ondura opens boards in the browser (the web app's board editor).

import { onduraAccounts, onduraApi } from "../../lib/ondura";
import { tl } from "../../lib/i18n";
import type { CallBoard, CallSession } from "./call";

/** The web address of a board shared by link. */
export async function boardUrl(key: string, board: CallBoard): Promise<string> {
  const account = (await onduraAccounts()).find((a) => a.key === key);
  if (!account) throw new Error(tl("Kein Ondura-Konto angemeldet."));
  return `${account.server}/mail#s=${board.token}`;
}

/** The call's board: the one shared already, or a new one in one's own files. */
export async function callBoard(key: string, call: CallSession): Promise<CallBoard> {
  if (call.board) return call.board;
  const drives = (await onduraApi<{ drives: { id: number; kind: string }[] }>(key, "GET", "/cloud/drives")).drives ?? [];
  const own = drives.find((d) => d.kind === "personal");
  if (!own) throw new Error(tl("Ihr Konto hat keinen Dateispeicher auf dem Server."));
  const name = tl("Whiteboards");
  const items = (await onduraApi<{ items: { id: number; kind: string; name: string }[] }>(key, "GET", "/cloud/items", { drive: own.id })).items ?? [];
  const folder = items.find((x) => x.kind === "folder" && x.name === name)?.id ?? (await onduraApi<{ id: number }>(key, "POST", "/cloud/folder", {}, { drive: own.id, parent: null, name, existing: true })).id;
  const d = new Date();
  const pad = (x: number) => String(x).padStart(2, "0");
  const title = call.title.replace(/[\\/:*?"<>|]/g, " ").trim();
  const made = await onduraApi<{ item: number }>(key, "POST", "/cloud/office/new", {}, { drive: own.id, parent: folder, kind: "whiteboard", name: `${tl("Whiteboard")} ${title} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}` });
  const link = await onduraApi<{ token: string }>(key, "POST", "/cloud/link", {}, { item: made.item, write: true, expires_days: 30 });
  // Someone else may have shared one meanwhile.
  if (call.board) return call.board;
  const board = { token: link.token, item: made.item };
  call.shareBoard(board);
  return board;
}
