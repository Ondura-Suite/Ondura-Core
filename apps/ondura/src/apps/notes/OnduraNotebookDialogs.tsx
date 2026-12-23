// Dialogs for notebooks of an Ondura Server: sharing a notebook with people,
// and page templates (the caller's own and the
// notebook's).

import { useCallback, useEffect, useState } from "react";
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Dropdown, Field, Input, MessageBar, MessageBarBody, Option, Radio, RadioGroup, Spinner, Text, makeStyles, tokens } from "@fluentui/react-components";
import { Delete16Regular, DocumentAdd20Regular } from "@fluentui/react-icons";
import { errorMessage } from "../../lib/api";
import { tl } from "../../lib/i18n";
import * as ond from "./ondnotes";
import { RecipientInput } from "../mail/RecipientInput";
import { askUser } from "../../shell/confirm";

const useStyles = makeStyles({
  col: { display: "flex", flexDirection: "column", gap: "10px" },
  row: { display: "flex", alignItems: "center", gap: "8px" },
  grow: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column" },
  muted: { color: tokens.colorNeutralForeground3 },
  item: { display: "flex", alignItems: "center", gap: "8px", padding: "6px 8px", borderRadius: tokens.borderRadiusMedium, cursor: "pointer", ":hover": { background: tokens.colorNeutralBackground1Hover } },
  head: { fontWeight: tokens.fontWeightSemibold, marginTop: "6px" },
});

function Shell({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 520, width: "100%" }}>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10, maxHeight: "65vh", overflowY: "auto" }}>{children}</DialogContent>
          <DialogActions>
            <Button onClick={onClose}>{tl("Schließen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

const ROLE = (r: string) => (r === "viewer" ? tl("Kann anzeigen") : tl("Kann bearbeiten"));

export function ShareNotebookDialog({ account, notebook, name, onClose }: { account: string; notebook: string; name: string; onClose: () => void }) {
  const s = useStyles();
  const [access, setAccess] = useState<Awaited<ReturnType<typeof ond.notebookAccess>> | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"editor" | "viewer">("editor");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => void ond.notebookAccess(account, notebook).then(setAccess, (e) => setError(errorMessage(e))), [account, notebook]);
  const run = async (f: () => Promise<ond.NotebookMember[]>) => {
    try {
      const members = await f();
      setAccess((a) => a && { ...a, members });
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Shell title={tl("„{0}“ freigeben", name)} onClose={onClose}>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      {!access && !error && <Spinner size="small" />}
      {access?.site && <Text>{tl("Dieses Notizbuch gehört zu einer Website. Es ist für alle Mitglieder der Website freigegeben; Mitglieder verwalten Sie in Ondura Sites.")}</Text>}
      {access && !access.site && (
        <div className={s.col}>
          {access.canManage ? (
            <div className={s.row}>
              <RecipientInput
                single
                appearance="outline"
                style={{ flex: 1, minWidth: 0 }}
                value={email}
                placeholder={tl("Name oder E-Mail-Adresse")}
                onChange={setEmail}
                onEnter={() => email.trim() && void run(() => ond.shareNotebook(account, notebook, email.trim(), role)).then(() => setEmail(""))}
              />
              <Dropdown value={ROLE(role)} selectedOptions={[role]} onOptionSelect={(_, d) => setRole(d.optionValue as "editor" | "viewer")} style={{ minWidth: 150 }}>
                <Option value="editor">{tl("Kann bearbeiten")}</Option>
                <Option value="viewer">{tl("Kann anzeigen")}</Option>
              </Dropdown>
              <Button appearance="primary" disabled={!email.trim()} onClick={() => void run(() => ond.shareNotebook(account, notebook, email.trim(), role)).then(() => setEmail(""))}>
                {tl("Freigeben")}
              </Button>
            </div>
          ) : (
            <Text className={s.muted}>{tl("Nur die Besitzerin oder der Besitzer ({0}) kann weitere Personen einladen.", access.ownerName)}</Text>
          )}
          {access.members.length === 0 && <Text className={s.muted}>{tl("Das Notizbuch ist noch mit niemandem geteilt.")}</Text>}
          {access.members.map((m) => (
            <div key={m.userId} className={s.row}>
              <div className={s.grow}>
                <Text weight="semibold">{m.name || m.email}</Text>
                <Text size={200} className={s.muted}>
                  {m.email}
                </Text>
              </div>
              {access.canManage ? (
                <Dropdown size="small" value={ROLE(m.role)} selectedOptions={[m.role]} onOptionSelect={(_, d) => void run(() => ond.shareNotebook(account, notebook, m.email, d.optionValue as "editor" | "viewer"))} style={{ minWidth: 140 }}>
                  <Option value="editor">{tl("Kann bearbeiten")}</Option>
                  <Option value="viewer">{tl("Kann anzeigen")}</Option>
                </Dropdown>
              ) : (
                <Text className={s.muted}>{ROLE(m.role)}</Text>
              )}
              {(access.canManage || m.userId === access.me) && (
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<Delete16Regular />}
                  aria-label={m.userId === access.me ? tl("Notizbuch verlassen") : tl("Entfernen")}
                  title={m.userId === access.me ? tl("Notizbuch verlassen") : tl("Entfernen")}
                  onClick={() => void run(() => ond.unshareNotebook(account, notebook, m.userId))}
                />
              )}
            </div>
          ))}
        </div>
      )}
    </Shell>
  );
}

/** Choose a template for a new page. */
export function PageTemplatesDialog({ account, notebook, onPick, onClose }: { account: string; notebook: string; onPick: (t: ond.PageTemplate) => void; onClose: () => void }) {
  const s = useStyles();
  const [list, setList] = useState<{ mine: ond.PageTemplate[]; notebook: ond.PageTemplate[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => ond.pageTemplates(account, notebook).then(setList, (e) => setError(errorMessage(e))), [account, notebook]);
  useEffect(() => void load(), [load]);
  const remove = async (t: ond.PageTemplate) => {
    if (!(await askUser(tl("Vorlage „{0}“ löschen?", t.name)))) return;
    try {
      await ond.deletePageTemplate(account, t.id);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const group = (title: string, items: ond.PageTemplate[], deletable: (t: ond.PageTemplate) => boolean) =>
    items.length > 0 && (
      <>
        <Text className={s.head}>{title}</Text>
        {items.map((t) => (
          <div key={t.id} className={s.item} onClick={() => onPick(t)}>
            <DocumentAdd20Regular />
            <div className={s.grow}>
              <Text>{t.name}</Text>
              <Text size={200} className={s.muted} truncate wrap={false}>
                {t.body.replace(/[#*_>`-]/g, "").slice(0, 120)}
              </Text>
            </div>
            {deletable(t) && (
              <Button
                size="small"
                appearance="subtle"
                icon={<Delete16Regular />}
                aria-label={tl("Vorlage löschen")}
                title={tl("Vorlage löschen")}
                onClick={(e) => {
                  e.stopPropagation();
                  void remove(t);
                }}
              />
            )}
          </div>
        ))}
      </>
    );
  return (
    <Shell title={tl("Seitenvorlagen")} onClose={onClose}>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      {!list && !error && <Spinner size="small" />}
      {list && list.mine.length + list.notebook.length === 0 && <Text className={s.muted}>{tl("Noch keine Vorlagen. Speichern Sie eine Seite über ihr Kontextmenü als Vorlage.")}</Text>}
      {list && group(tl("Vorlagen dieses Notizbuchs"), list.notebook, (t) => !!t.canDelete)}
      {list && group(tl("Meine Vorlagen"), list.mine, () => true)}
    </Shell>
  );
}

/** Save a page as a template, for oneself or for everyone in the notebook. */
export function SavePageTemplateDialog({ account, notebook, page, title, onClose }: { account: string; notebook: string; page: string; title: string; onClose: (saved: boolean) => void }) {
  const s = useStyles();
  const [name, setName] = useState(title || tl("Vorlage"));
  const [scope, setScope] = useState<"mine" | "notebook">("mine");
  const [canShare, setCanShare] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(
    () =>
      void ond.pageTemplates(account, notebook).then(
        (r) => setCanShare(r.canAddToNotebook),
        () => {},
      ),
    [account, notebook],
  );
  const save = async () => {
    setBusy(true);
    try {
      const body = await ond.pageMarkdown(account, page);
      await ond.savePageTemplate(account, name.trim(), body, scope === "notebook" ? Number(notebook) : 0);
      onClose(true);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose(false)}>
      <DialogSurface style={{ maxWidth: 440 }}>
        <DialogBody>
          <DialogTitle>{tl("Als Seitenvorlage speichern")}</DialogTitle>
          <DialogContent className={s.col}>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            <Field label={tl("Name der Vorlage")} required>
              <Input value={name} autoFocus onChange={(_, d) => setName(d.value)} />
            </Field>
            {canShare && (
              <RadioGroup value={scope} onChange={(_, d) => setScope(d.value as "mine" | "notebook")}>
                <Radio value="mine" label={tl("Nur für mich")} />
                <Radio value="notebook" label={tl("Für alle in diesem Notizbuch")} />
              </RadioGroup>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabled={busy || !name.trim()} onClick={() => void save()}>
              {tl("Speichern")}
            </Button>
            <Button onClick={() => onClose(false)}>{tl("Abbrechen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
