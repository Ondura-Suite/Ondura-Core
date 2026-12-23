// The app's own questions (delete, leave, load foreign data). Never use the
// browser's confirm(): in the desktop app Tauri's dialog plugin replaces it
// with one that answers later, so `if (!confirm(…)) return` goes on at once,
// whatever the user clicks then (confirm.test.ts looks for it).

import { type ReactNode, useSyncExternalStore } from "react";
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle } from "@fluentui/react-components";
import { tl } from "../lib/i18n";

interface Ask {
  title: string;
  text: ReactNode;
  /** Labels of the buttons that do something, e.g. "Löschen"; the first is the suggested one. */
  actions: string[];
  done: (chosen: number) => void;
}

let current: Ask | null = null;
const listeners = new Set<() => void>();
const set = (a: Ask | null) => {
  current = a;
  listeners.forEach((l) => l());
};

/** Asks and resolves with the index of the chosen action (-1 when dismissed). */
export function askChoice(title: string, text: ReactNode, actions: string[]): Promise<number> {
  current?.done(-1);
  return new Promise((done) => set({ title, text, actions, done }));
}

/** Asks and resolves with the answer (false when dismissed). */
export const askConfirm = async (title: string, text: ReactNode, action: string): Promise<boolean> => (await askChoice(title, text, [action])) === 0;

/** Title and text of a question: the sentence with the question mark, and the others. */
export function parts(question: string, action: string): [string, string] {
  let title = question;
  let text = "";
  const end = question.lastIndexOf("? ") + 1;
  const start = question.lastIndexOf(". ") + 2;
  // A "? " or ". " inside the name of a page or plan ends nothing.
  if (end && !question.includes("?", end)) [title, text] = [question.slice(0, end), question.slice(end + 1)];
  else if (start > 1 && !/["«»“”„]/.test(question)) [title, text] = [question.slice(start), question.slice(0, start - 1)];
  // The title doesn't scroll: a name of many lines would push the buttons out of the window.
  return title.length > 200 ? [action, question] : [title, text];
}

/**
 * `confirm` for the whole suite: `if (!(await askUser(question))) return;`
 * `action` is the label of the button that goes on.
 */
export const askUser = (question: string, action = tl("Löschen")): Promise<boolean> => askConfirm(...parts(question, action), action);

/** Rendered once per window (main.tsx). */
export function ConfirmHost() {
  const a = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => current,
  );
  const answer = (chosen: number) => {
    if (!a) return;
    set(null);
    a.done(chosen);
  };
  return (
    <Dialog open={!!a} onOpenChange={(_, d) => !d.open && answer(-1)}>
      <DialogSurface style={{ maxWidth: (a?.actions.length ?? 1) > 1 ? 600 : 440 }}>
        <DialogBody>
          <DialogTitle>{a?.title}</DialogTitle>
          {a?.text && <DialogContent>{a.text}</DialogContent>}
          <DialogActions fluid style={{ justifyContent: "flex-end", flexWrap: "wrap" }}>
            {a?.actions.map((label, i) => (
              <Button key={i} appearance={i ? "secondary" : "primary"} style={{ whiteSpace: "nowrap" }} onClick={() => answer(i)}>
                {label}
              </Button>
            ))}
            <Button appearance="secondary" onClick={() => answer(-1)}>
              {tl("Abbrechen")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
