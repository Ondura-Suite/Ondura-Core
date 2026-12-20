// The one-time question whether the organisation's Ondura server may manage
// Ondura's updates on this computer (see src-tauri/src/managed_updates.rs).
// Asked once per server, in the window that has the focus; the Microsoft
// Store app and installations that can't update themselves are never asked.

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Text } from "@fluentui/react-components";
import { isTauri } from "../lib/api";
import { tl } from "../lib/i18n";

interface Question {
  server: string;
  organization: string;
  host: string;
}

export function ManagedUpdatesQuestion() {
  const [q, setQ] = useState<Question | null>(null);
  useEffect(() => {
    if (!isTauri) return;
    let stop = false;
    const look = async () => {
      if (stop || !document.hasFocus()) return;
      const open = await invoke<Question[]>("managed_updates_pending").catch(() => []);
      // Answered meanwhile (in another window): gone here too.
      if (!stop) setQ((cur) => open.find((o) => o.server === cur?.server) ?? open[0] ?? null);
    };
    // Not in the middle of the start.
    const t = setTimeout(() => void look(), 4000);
    window.addEventListener("focus", look);
    return () => {
      stop = true;
      clearTimeout(t);
      window.removeEventListener("focus", look);
    };
  }, []);
  if (!q) return null;
  const answer = async (allow: boolean) => {
    await invoke("managed_updates_answer", { server: q.server, allow }).catch(() => {});
    const rest = await invoke<Question[]>("managed_updates_pending").catch(() => []);
    setQ(rest[0] ?? null);
  };
  return (
    <Dialog open modalType="alert">
      <DialogSurface style={{ maxWidth: 520 }}>
        <DialogBody>
          <DialogTitle>{tl("Updates durch Ihre Organisation verwalten?")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Text>{tl("„{0}“ ({1}) möchte die Updates von Ondura auf diesem Gerät verwalten. Die Organisation kann dann ein Update auf eine bestimmte Version anstoßen, das Ondura im Hintergrund installiert.", q.organization, q.host)}</Text>
            <Text>{tl("Die Updates selbst kommen weiter direkt von Ondura und werden vor der Installation wie immer geprüft. Wenn Sie ablehnen, kann die Organisation keine Updates anstoßen, und Ondura aktualisiert sich weiter selbst.")}</Text>
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={() => void answer(true)}>
              {tl("Erlauben")}
            </Button>
            <Button onClick={() => void answer(false)}>{tl("Nicht erlauben")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
