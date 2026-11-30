// The version history and the sharing of a file in the Ondura folder,
// opened from the Explorer's context menu ("Version history", "Share",
// like OneDrive's), and the drive's recycle bin (panel menu): a small window
// around the dialogs of the libraries.

import { useEffect, useMemo, useState } from "react";
import { MessageBar, MessageBarBody, Spinner } from "@fluentui/react-components";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { errorMessage } from "../../lib/api";
import { splashDone } from "../../shell/splash";
import { sitesApi, type DriveEntry } from "../sites/api";
import { ShareDialog, TrashDialog, VersionsDialog } from "../sites/LibraryDialogs";
import { onduraAccounts, onduraApi, type OnduraAccount } from "../../lib/ondura";
import { tl } from "../../lib/i18n";

/** The small window opened from the Explorer: version history or sharing. */
export const DRIVE_TOOL = (window as { __ONDURA_DRIVE_TOOL__?: { kind: "versions" | "share" | "trash"; path: string } }).__ONDURA_DRIVE_TOOL__;

export function DriveTool({ kind, path }: { kind: "versions" | "share" | "trash"; path: string }) {
  return kind === "trash" ? <DriveTrash account={path} /> : <FileTool kind={kind} path={path} />;
}

/** The recycle bin of the personal drive (`account`: the Ondura account). */
function DriveTrash({ account }: { account: string }) {
  const api = useMemo(() => sitesApi(account), [account]);
  const [drive, setDrive] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    splashDone();
    void onduraApi<{ drives: { id: number; kind: string }[] }>(account, "GET", "/cloud/drives").then(
      (r) => {
        const d = r.drives.find((x) => x.kind === "personal");
        if (d) setDrive(d.id);
        else setError(tl("Das Ondura-Konto hat keinen persönlichen Speicher."));
      },
      (e) => setError(errorMessage(e)),
    );
  }, [account]);
  if (error)
    return (
      <MessageBar intent="error" style={{ margin: 16 }}>
        <MessageBarBody>{error}</MessageBarBody>
      </MessageBar>
    );
  if (drive === null) return <Spinner style={{ marginTop: 48 }} />;
  return <TrashDialog api={api} drive={drive} writable onClose={() => void getCurrentWindow().close()} onChanged={() => {}} />;
}

function FileTool({ kind, path }: { kind: "versions" | "share"; path: string }) {
  const [found, setFound] = useState<{ key: string; item: number; name: string; folder: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    invoke<{ key: string; item: number; name: string; folder: boolean }>("drive_item_of", { path }).then(setFound, (e) => setError(errorMessage(e)));
    splashDone();
  }, [path]);
  const api = useMemo(() => (found ? sitesApi(found.key) : null), [found]);
  const [account, setAccount] = useState<OnduraAccount | null>(null);
  useEffect(() => {
    if (found) void onduraAccounts().then((l) => setAccount(l.find((a) => a.key === found.key) ?? null));
  }, [found]);
  const close = () => void getCurrentWindow().close();
  if (error)
    return (
      <MessageBar intent="error" style={{ margin: 16 }}>
        <MessageBarBody>{error}</MessageBarBody>
      </MessageBar>
    );
  if (!found || !api) return <Spinner style={{ marginTop: 48 }} />;
  const entry: DriveEntry = { id: found.item, drive: 0, parent: null, kind: found.folder ? "folder" : "file", name: found.name, size: 0, updated: 0 };
  if (kind === "share") return account ? <ShareDialog api={api} account={account} entry={entry} onClose={close} /> : <Spinner style={{ marginTop: 48 }} />;
  return <VersionsDialog api={api} entry={entry} writable onClose={close} onChanged={() => {}} />;
}
