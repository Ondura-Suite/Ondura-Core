// Export a whole account as a mailbox archive (ZIP: folders of .eml files and
// ondura-mailbox.json, the same format as the Ondura web app) and import such
// archives, .mbox and .eml files into an account. Works for every account
// type; dates, read and flag state are kept.

import { useEffect, useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  MessageBar,
  MessageBarBody,
  ProgressBar,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { api, errorMessage, isTauri } from "../../lib/api";
import type { Account, TransferSummary } from "../../lib/types";
import { tl } from "../../lib/i18n";

const useStyles = makeStyles({
  body: { display: "flex", flexDirection: "column", gap: "12px" },
  hint: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
});

export type TransferMode = "export" | "import";

interface Props {
  account: Account | null;
  mode: TransferMode;
  onClose: () => void;
  /** After an import: the account's folders changed. */
  onImported?: (account: Account) => void;
}

export function MailboxTransferDialog({ account, mode, onClose, onImported }: Props) {
  const s = useStyles();
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ done: number; skipped: number; total: number; folder: string } | null>(null);
  const [result, setResult] = useState<TransferSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!account) return;
    setRunning(false);
    setProgress(null);
    setResult(null);
    setError(null);
    let off: (() => void) | undefined;
    void api.onSync((e) => {
      if (e.type === "transfer" && e.accountId === account.id) setProgress({ done: e.done, skipped: e.skipped, total: e.total, folder: e.folder });
    }).then((u) => (off = u));
    return () => off?.();
  }, [account]);

  const start = async () => {
    if (!account || !isTauri) return;
    const dialog = await import("@tauri-apps/plugin-dialog");
    let run: () => Promise<TransferSummary>;
    if (mode === "export") {
      const day = new Date().toISOString().slice(0, 10);
      const path = await dialog.save({ defaultPath: `${account.email} ${day}.zip`, filters: [{ name: tl("Postfach-Archiv"), extensions: ["zip"] }] });
      if (!path) return;
      const target = /\.zip$/i.test(path) ? path : `${path}.zip`;
      run = () => api.exportMailbox(account.id, target);
    } else {
      const picked = await dialog.open({
        multiple: true,
        title: tl("Postfach importieren"),
        filters: [
          { name: tl("Postfach-Archiv, mbox oder E-Mail"), extensions: ["zip", "mbox", "mbx", "eml"] },
          { name: tl("Alle Dateien"), extensions: ["*"] },
        ],
      });
      const paths = !picked ? [] : Array.isArray(picked) ? picked : [picked];
      if (!paths.length) return;
      run = () => api.importMailbox(account.id, paths);
    }
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      setResult(await run());
      if (mode === "import") onImported?.(account);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setRunning(false);
    }
  };

  const close = () => {
    if (running) void api.cancelMailboxTransfer();
    else onClose();
  };

  const title = mode === "export" ? tl("Postfach exportieren") : tl("Postfach importieren");
  return (
    <Dialog open={!!account} onOpenChange={(_, d) => !d.open && close()}>
      <DialogSurface style={{ maxWidth: 520 }}>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent className={s.body}>
            <div>
              <b>{tl("Konto")}:</b> {account?.email}
            </div>
            <div className={s.hint}>
              {mode === "export"
                ? tl("Alle Ordner und Nachrichten werden als ZIP-Archiv gespeichert: pro Ordner die Nachrichten als .eml-Dateien, dazu Eingangsdatum, Gelesen- und Markiert-Status. Das Archiv lässt sich in jedes Konto in Ondura (Desktop oder Web-App) wieder importieren, die .eml-Dateien öffnen auch andere Programme.")
                : tl("Wählen Sie ein Postfach-Archiv (ZIP aus „Postfach exportieren“), .mbox-Dateien (Thunderbird, Apple Mail und andere) oder .eml-Dateien. Ordner werden angelegt, Posteingang, Gesendet usw. landen in den passenden Ordnern, Datum und Status bleiben erhalten. Nachrichten, die schon im Ordner liegen, werden übersprungen.")}
            </div>
            {running && (
              <>
                <ProgressBar value={progress && progress.total ? Math.min(1, (progress.done + progress.skipped) / progress.total) : undefined} />
                <div>
                  {progress?.folder ? `${progress.folder} · ` : ""}
                  {mode === "export"
                    ? tl("{0} Nachricht(en) exportiert", progress?.done ?? 0)
                    : tl("{0} importiert, {1} schon vorhanden", progress?.done ?? 0, progress?.skipped ?? 0)}
                </div>
              </>
            )}
            {result && (
              <MessageBar intent={result.failed ? "warning" : "success"}>
                <MessageBarBody>
                  {mode === "export" ? tl("{0} Nachricht(en) exportiert", result.done) : tl("{0} importiert, {1} schon vorhanden", result.done, result.skipped)}
                  {result.failed ? ` · ${tl("{0} Nachricht(en) fehlgeschlagen", result.failed)}` : ""}
                </MessageBarBody>
              </MessageBar>
            )}
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
          </DialogContent>
          <DialogActions>
            {!running && !result && (
              <Button appearance="primary" onClick={() => void start()}>
                {mode === "export" ? tl("Speichern unter…") : tl("Dateien auswählen…")}
              </Button>
            )}
            <Button onClick={close}>{running ? tl("Abbrechen") : tl("Schließen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
