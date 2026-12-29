// Libraries of the Ondura account outside its sites' pages, like the
// server's Files app: every library the account is a member of, new
// libraries, and for their owners members, renaming and deleting.

import { useCallback, useEffect, useState } from "react";
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Dropdown, Field, Input, MessageBar, MessageBarBody, Option, Spinner, Text } from "@fluentui/react-components";
import { Add20Regular, ArrowLeft20Regular, Delete20Regular, Library20Regular, People20Regular, Rename20Regular } from "@fluentui/react-icons";
import { errorMessage } from "../../lib/api";
import { tl } from "../../lib/i18n";
import { onduraApi, type OnduraAccount } from "../../lib/ondura";
import { DocEditor, LibraryPage } from "./Library";
import type { DriveEntry, Role, SitesApi } from "./api";
import { Confirm, Person, useSiteStyles } from "./ui";
import { RecipientInput } from "../mail/RecipientInput";
import { parseAddresses } from "../../lib/format";

interface Library {
  id: number;
  name: string;
  role: Role;
}

interface Member {
  id: number;
  email: string;
  name: string;
  role: Role;
}

const ROLE_LABELS = (): Record<Role, string> => ({ owner: tl("Besitzer"), editor: tl("Bearbeiter"), viewer: tl("Leser") });

export function Libraries({ api, account }: { api: SitesApi; account: OnduraAccount }) {
  const s = useSiteStyles();
  const [list, setList] = useState<Library[] | null>(null);
  const [open, setOpen] = useState<Library | null>(null);
  const [doc, setDoc] = useState<DriveEntry | null>(null);
  const [ask, setAsk] = useState<{ title: string; value: string; then: (v: string) => Promise<void> } | null>(null);
  const [members, setMembers] = useState<Library | null>(null);
  const [confirm, setConfirm] = useState<{ text: string; then: () => void } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await onduraApi<{ drives: { id: number; kind: string; name: string; role: Role }[] }>(account.key, "GET", "/cloud/drives");
      setList(r.drives.filter((d) => d.kind === "library").map((d) => ({ id: d.id, name: d.name, role: d.role })));
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [account.key]);
  useEffect(() => void load(), [load]);
  const run = async (f: () => Promise<unknown>) => {
    try {
      setError(null);
      await f();
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  if (doc)
    return (
      <div className={s.scroll} data-frame={`doc${doc.id}`}>
        <DocEditor key={doc.id} api={api} account={account} entry={doc} onClose={() => setDoc(null)} />
      </div>
    );
  return (
    <div className={s.scroll} data-frame="libraries">
      <div className={s.narrow} data-frame={open ? `library${open.id}` : list ? "all" : ""}>
        {error && (
          <MessageBar intent="error">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        )}
        {open ? (
          <>
            <div className={s.row}>
              <Button appearance="subtle" icon={<ArrowLeft20Regular />} onClick={() => setOpen(null)}>
                {tl("Alle Bibliotheken")}
              </Button>
              <span className={s.grow} />
              {open.role === "owner" && (
                <>
                  <Button appearance="subtle" icon={<People20Regular />} onClick={() => setMembers(open)}>
                    {tl("Mitglieder")}
                  </Button>
                  <Button
                    appearance="subtle"
                    icon={<Rename20Regular />}
                    onClick={() => setAsk({ title: tl("Bibliothek umbenennen"), value: open.name, then: async (name) => (await onduraApi(account.key, "POST", "/cloud/library/rename", {}, { drive: open.id, name }), setOpen({ ...open, name })) })}
                  >
                    {tl("Umbenennen")}
                  </Button>
                  <Button
                    appearance="subtle"
                    icon={<Delete20Regular />}
                    onClick={() =>
                      setConfirm({
                        text: tl("Die Bibliothek „{0}“ mit allen Dateien für alle Mitglieder löschen?", open.name),
                        then: () => void run(async () => (await onduraApi(account.key, "POST", "/cloud/library/delete", {}, { drive: open.id }), setOpen(null))),
                      })
                    }
                  >
                    {tl("Löschen")}
                  </Button>
                </>
              )}
            </div>
            <div style={{ width: "100%" }}>
              <LibraryPage key={open.id} api={api} account={account} drive={open.id} name={open.name} role={open.role} onOpenDoc={setDoc} syncName={open.name} />
            </div>
          </>
        ) : (
          <>
            <div className={s.row}>
              <Text size={500} weight="semibold" className={s.grow}>
                {tl("Bibliotheken")}
              </Text>
              <Button appearance="primary" icon={<Add20Regular />} onClick={() => setAsk({ title: tl("Neue Bibliothek"), value: "", then: async (name) => void (await onduraApi(account.key, "POST", "/cloud/library", {}, { name })) })}>
                {tl("Neue Bibliothek")}
              </Button>
            </div>
            {!list && !error && <Spinner size="small" />}
            {list?.length === 0 && <Text className={s.muted}>{tl("Sie sind noch in keiner Bibliothek Mitglied.")}</Text>}
            {!!list?.length && (
              <section className={s.card} style={{ padding: 0 }}>
                <table className={s.table} data-list="libraries">
                  <tbody>
                    {list.map((l) => (
                      <tr key={l.id} data-row={l.id} className={s.rowLink} onClick={() => setOpen(l)}>
                        <td>
                          <span className={s.row} style={{ flexWrap: "nowrap" }}>
                            <Library20Regular />
                            <span className={s.ellipsis}>{l.name}</span>
                          </span>
                        </td>
                        <td className={s.muted} style={{ width: 140 }}>
                          {ROLE_LABELS()[l.role] ?? l.role}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}
          </>
        )}
      </div>
      {ask && <AskDialog {...ask} onClose={() => setAsk(null)} onDone={() => void load()} />}
      {members && <MembersDialog account={account} library={members} onClose={() => setMembers(null)} />}
      <Confirm text={confirm?.text ?? null} onAnswer={(yes) => (yes && confirm?.then(), setConfirm(null))} />
    </div>
  );
}

function AskDialog({ title, value, then, onClose, onDone }: { title: string; value: string; then: (v: string) => Promise<void>; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    try {
      await then(v.trim());
      onDone();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 420 }}>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Field label={tl("Name")} required>
              <Input value={v} autoFocus onChange={(_, d) => setV(d.value)} onKeyDown={(e) => e.key === "Enter" && v.trim() && void go()} />
            </Field>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabled={!v.trim()} onClick={() => void go()}>
              {tl("OK")}
            </Button>
            <Button onClick={onClose}>{tl("Abbrechen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** The members of a library and their roles (its owners change them). */
function MembersDialog({ account, library, onClose }: { account: OnduraAccount; library: Library; onClose: () => void }) {
  const [list, setList] = useState<Member[] | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("editor");
  const [error, setError] = useState<string | null>(null);
  const labels = ROLE_LABELS();
  const load = useCallback(
    () => onduraApi<{ members: Member[] }>(account.key, "GET", "/cloud/members", { drive: String(library.id) }).then((r) => setList(r.members), (e) => setError(errorMessage(e))),
    [account.key, library.id],
  );
  useEffect(() => void load(), [load]);
  const run = async (f: () => Promise<unknown>) => {
    setError(null);
    try {
      await f();
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const set = (mail: string, r: Role) => run(() => onduraApi(account.key, "POST", "/cloud/member", {}, { drive: library.id, email: mail, role: r }));
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 560 }}>
        <DialogBody>
          <DialogTitle>{tl("Mitglieder von „{0}“", library.name)}</DialogTitle>
          <DialogContent data-list="members" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
              <Field label={tl("Person")} style={{ flex: 1 }}>
                <RecipientInput appearance="outline" value={email} onChange={setEmail} />
              </Field>
              <Dropdown value={labels[role]} selectedOptions={[role]} onOptionSelect={(_, d) => d.optionValue && setRole(d.optionValue as Role)} style={{ minWidth: 140 }}>
                {(Object.keys(labels) as Role[]).map((r) => (
                  <Option key={r} value={r}>
                    {labels[r]}
                  </Option>
                ))}
              </Dropdown>
              <Button appearance="primary" icon={<Add20Regular />} disabled={!parseAddresses(email).length} onClick={() => void set(parseAddresses(email)[0].email, role).then(() => setEmail(""))}>
                {tl("Hinzufügen")}
              </Button>
            </div>
            {!list && !error && <Spinner size="small" />}
            {list?.map((m) => (
              <div key={m.id} data-row={m.id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <Person name={m.name || m.email} email={m.email} />
                </span>
                <Dropdown value={labels[m.role] ?? m.role} selectedOptions={[m.role]} onOptionSelect={(_, d) => d.optionValue && void set(m.email, d.optionValue as Role)} style={{ minWidth: 140 }}>
                  {(Object.keys(labels) as Role[]).map((r) => (
                    <Option key={r} value={r}>
                      {labels[r]}
                    </Option>
                  ))}
                </Dropdown>
                <Button appearance="subtle" icon={<Delete20Regular />} aria-label={tl("Entfernen")} onClick={() => void run(() => onduraApi(account.key, "POST", "/cloud/member/delete", {}, { drive: library.id, user: m.id }))} />
              </div>
            ))}
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>{tl("Schließen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
