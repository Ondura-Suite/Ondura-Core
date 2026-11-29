// The version history of a file in the Ondura folder, opened from the
// Explorer's context menu ("Version history", like OneDrive's): a small
// window around the version dialog of the libraries.

import { useEffect, useMemo, useState } from "react";
import { MessageBar, MessageBarBody, Spinner } from "@fluentui/react-components";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { errorMessage } from "../../lib/api";
import { splashDone } from "../../shell/splash";
import { sitesApi, type DriveEntry } from "../sites/api";
import { VersionsDialog } from "../sites/LibraryDialogs";

export const VERSIONS_PATH = (window as { __ONDURA_VERSIONS__?: string }).__ONDURA_VERSIONS__;

export function DriveVersions({ path }: { path: string }) {
  const [found, setFound] = useState<{ key: string; item: number; name: string; folder: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    invoke<{ key: string; item: number; name: string; folder: boolean }>("drive_item_of", { path }).then(setFound, (e) => setError(errorMessage(e)));
    splashDone();
  }, [path]);
  const api = useMemo(() => (found ? sitesApi(found.key) : null), [found]);
  const close = () => void getCurrentWindow().close();
  if (error)
    return (
      <MessageBar intent="error" style={{ margin: 16 }}>
        <MessageBarBody>{error}</MessageBarBody>
      </MessageBar>
    );
  if (!found || !api) return <Spinner style={{ marginTop: 48 }} />;
  const entry: DriveEntry = { id: found.item, drive: 0, parent: null, kind: found.folder ? "folder" : "file", name: found.name, size: 0, updated: 0 };
  return <VersionsDialog api={api} entry={entry} writable onClose={close} onChanged={() => {}} />;
}
