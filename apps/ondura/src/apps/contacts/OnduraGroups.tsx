// Contact groups of the Ondura account (its server's personal distribution
// lists, shared with the web app; addressing a message to one expands it).

import { useCallback, useEffect, useState } from "react";
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, MessageBar, MessageBarBody, Spinner, Text, tokens } from "@fluentui/react-components";
import { Add16Regular, Delete16Regular, PeopleTeam16Regular } from "@fluentui/react-icons";
import { errorMessage } from "../../lib/api";
import { parseAddresses } from "../../lib/format";
import { tl } from "../../lib/i18n";
import { onduraAccounts, onduraApi, type OnduraAccount } from "../../lib/ondura";
import { RecipientInput, forgetOnduraGroups } from "../mail/RecipientInput";

interface Member {
  name: string;
  email: string;
}
interface Group {
  id: number;
  name: string;
  members: Member[];
}

/** The Ondura account with a mailbox whose contact groups are shown, `null` without one. */
export function useOnduraMailAccount(): OnduraAccount | null {
  const [o, setO] = useState<OnduraAccount | null>(null);
  useEffect(() => {
    let live = true;
    void onduraAccounts().then((l) => live && setO(l.find((a) => a.mail) ?? null));
    return () => {
      live = false;
    };
  }, []);
  return o;
}

export function ContactGroupsDialog({ account, onClose }: { account: OnduraAccount; onClose: () => void }) {
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [edit, setEdit] = useState<Group | null>(null);
  const [add, setAdd] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    () => onduraApi<{ groups: Group[] }>(account.key, "GET", "/contact-groups").then((r) => setGroups(r.groups), (e) => setError(errorMessage(e))),
    [account.key],
  );
  useEffect(() => void load(), [load]);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      forgetOnduraGroups();
      await load();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const addMembers = () => {
    if (!edit) return;
    const known = new Set(edit.members.map((m) => m.email.toLowerCase()));
    const more = parseAddresses(add).filter((a) => !known.has(a.email.toLowerCase())).map((a) => ({ name: a.name ?? "", email: a.email }));
    setEdit({ ...edit, members: [...edit.members, ...more] });
    setAdd("");
  };
  const save = () =>
    edit &&
    void run(() => onduraApi(account.key, "POST", "/contact-group", {}, { id: edit.id || undefined, name: edit.name.trim(), members: edit.members })).then((ok) => ok && setEdit(null));
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 560 }}>
        <DialogBody>
          <DialogTitle>{edit ? (edit.id ? tl("Kontaktgruppe bearbeiten") : tl("Neue Kontaktgruppe")) : tl("Kontaktgruppen")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {edit ? (
              <>
                <Field label={tl("Name")} required>
                  <Input value={edit.name} autoFocus onChange={(_, d) => setEdit({ ...edit, name: d.value })} />
                </Field>
                <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
                  <Field label={tl("Mitglieder hinzufügen")} style={{ flex: 1 }}>
                    <RecipientInput appearance="outline" value={add} onChange={setAdd} />
                  </Field>
                  <Button icon={<Add16Regular />} disabled={!parseAddresses(add).length} onClick={addMembers}>
                    {tl("Hinzufügen")}
                  </Button>
                </div>
                {edit.members.length === 0 && <Text size={200}>{tl("Noch keine Mitglieder.")}</Text>}
                {edit.members.map((m) => (
                  <div key={m.email} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Text style={{ flex: 1, minWidth: 0 }}>
                      {m.name ? `${m.name} ` : ""}
                      <span style={{ color: tokens.colorNeutralForeground3 }}>{m.email}</span>
                    </Text>
                    <Button size="small" appearance="subtle" icon={<Delete16Regular />} aria-label={tl("Entfernen")} onClick={() => setEdit({ ...edit, members: edit.members.filter((x) => x !== m) })} />
                  </div>
                ))}
              </>
            ) : (
              <>
                <Text size={200}>{tl("Gruppen Ihres Ondura Servers: an eine Gruppe adressiert, geht die Nachricht an alle ihre Mitglieder. Die Web-App zeigt dieselben Gruppen.")}</Text>
                {!groups && !error && <Spinner size="small" />}
                {groups?.length === 0 && <Text>{tl("Noch keine Kontaktgruppen.")}</Text>}
                {groups?.map((g) => (
                  <div key={g.id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <PeopleTeam16Regular />
                    <Text style={{ flex: 1 }}>
                      {g.name} <span style={{ color: tokens.colorNeutralForeground3 }}>({g.members.length})</span>
                    </Text>
                    <Button size="small" onClick={() => setEdit(structuredClone(g))}>
                      {tl("Bearbeiten")}
                    </Button>
                    <Button size="small" appearance="subtle" icon={<Delete16Regular />} aria-label={tl("Löschen")} disabled={busy} onClick={() => void run(() => onduraApi(account.key, "POST", "/contact-group/delete", {}, { id: g.id }))} />
                  </div>
                ))}
              </>
            )}
          </DialogContent>
          <DialogActions>
            {edit ? (
              <>
                <Button appearance="primary" disabled={busy || !edit.name.trim()} onClick={save}>
                  {tl("Speichern")}
                </Button>
                <Button onClick={() => setEdit(null)}>{tl("Zurück")}</Button>
              </>
            ) : (
              <>
                <Button appearance="primary" icon={<Add16Regular />} onClick={() => setEdit({ id: 0, name: "", members: [] })}>
                  {tl("Neue Kontaktgruppe")}
                </Button>
                <Button onClick={onClose}>{tl("Schließen")}</Button>
              </>
            )}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
