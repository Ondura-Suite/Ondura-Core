// Holds back the automatic update restart (src-tauri/src/update.rs) while
// a window is in a call or has unsaved work.

import { useEffect, useId } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./api";

export function useUpdateBusy(what: string, busy: boolean) {
  const reason = `${what}${useId()}`;
  useEffect(() => {
    if (!isTauri || !busy) return;
    void invoke("update_busy", { reason, busy: true }).catch(() => {});
    return () => void invoke("update_busy", { reason, busy: false }).catch(() => {});
  }, [reason, busy]);
}
