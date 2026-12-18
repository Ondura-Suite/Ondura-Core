// The app's own yes/no question for Ondura Meet (leave, delete). The
// browser's confirm() doesn't block in the desktop webview: the action ran
// before the question was answered.

import { useSyncExternalStore } from "react";
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle } from "@fluentui/react-components";
import { tl } from "../../lib/i18n";

interface Ask {
  title: string;
  text: string;
  /** Label of the button that does it, e.g. "Löschen". */
  action: string;
  done: (yes: boolean) => void;
}

let current: Ask | null = null;
const listeners = new Set<() => void>();
const set = (a: Ask | null) => {
  current = a;
  listeners.forEach((l) => l());
};

/** Asks and resolves with the answer (false when dismissed). */
export function askConfirm(title: string, text: string, action: string): Promise<boolean> {
  current?.done(false);
  return new Promise((done) => set({ title, text, action, done }));
}

/** Rendered once in the Meet window. */
export function ConfirmHost() {
  const a = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => current,
  );
  const answer = (yes: boolean) => {
    if (!a) return;
    set(null);
    a.done(yes);
  };
  return (
    <Dialog open={!!a} onOpenChange={(_, d) => !d.open && answer(false)}>
      <DialogSurface style={{ maxWidth: 440 }}>
        <DialogBody>
          <DialogTitle>{a?.title}</DialogTitle>
          <DialogContent>{a?.text}</DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={() => answer(true)}>
              {a?.action}
            </Button>
            <Button appearance="secondary" onClick={() => answer(false)}>
              {tl("Abbrechen")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
