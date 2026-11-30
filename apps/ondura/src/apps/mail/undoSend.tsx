// "Undo send", like Outlook: a message waits a few seconds in the outbox
// before it goes out; the toast's "Undo" takes it back into a new compose
// window. The delay is set in the mail settings (0 turns it off).

import { Link, Toast, ToastTitle, useToastController } from "@fluentui/react-components";
import { useCallback } from "react";
import { api, errorMessage, isTauri } from "../../lib/api";
import { tl } from "../../lib/i18n";
import type { OutgoingMessage } from "../../lib/types";
import { TOASTER_ID, useNotify } from "../../shell/notify";

const KEY = "ondura.mail.undoSend";
export const UNDO_CHOICES = [0, 5, 10, 20, 30];

/** Seconds a message waits before it is sent (default 5). */
export function undoSeconds(): number {
  try {
    const v = localStorage.getItem(KEY);
    const n = v === null ? 5 : Number(v);
    return UNDO_CHOICES.includes(n) ? n : 5;
  } catch {
    return 5;
  }
}

export function setUndoSeconds(n: number) {
  try {
    localStorage.setItem(KEY, String(n));
  } catch {
    /* not remembered */
  }
}

/**
 * Sends a message with the "Undo" toast. Messages with their own send time
 * go as before; `false` then (the caller reports them), `true` when this
 * showed the toast.
 */
export function useSendWithUndo(reopen: (accountId: string, message: OutgoingMessage) => void) {
  const { dispatchToast, dismissToast } = useToastController(TOASTER_ID);
  const notify = useNotify();
  return useCallback(
    async (accountId: string, message: OutgoingMessage): Promise<boolean> => {
      const secs = message.sendAt || !isTauri ? 0 : undoSeconds();
      if (!secs) {
        await api.send(accountId, message);
        return false;
      }
      const op = await api.send(accountId, { ...message, sendAt: new Date(Date.now() + secs * 1000).toISOString() });
      if (op == null) return false;
      const toastId = `undo-send-${op}`;
      const undo = async () => {
        dismissToast(toastId);
        try {
          const back = await api.unsend(accountId, op);
          if (back) reopen(accountId, { ...back, sendAt: null });
          else notify(tl("Die Nachricht ist bereits unterwegs."), message.subject || undefined, "warning");
        } catch (e) {
          notify(tl("Senden rückgängig machen"), errorMessage(e), "error");
        }
      };
      dispatchToast(
        <Toast>
          <ToastTitle
            action={
              <Link as="button" onClick={() => void undo()}>
                {tl("Rückgängig")}
              </Link>
            }
          >
            {message.subject ? tl("„{0}“ wird gesendet …", message.subject) : tl("Wird gesendet…")}
          </ToastTitle>
        </Toast>,
        { toastId, intent: "info", timeout: Math.max(1000, secs * 1000 - 1200) },
      );
      return true;
    },
    [dispatchToast, dismissToast, notify, reopen],
  );
}
