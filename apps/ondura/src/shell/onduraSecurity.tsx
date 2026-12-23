// Security of the Ondura account, as in the server's web app: the
// password, two-step sign-in with an authenticator app, app passwords for
// mail apps and the passkeys of the account. Passkeys are added and removed
// in the browser, where the server's own address is (they belong to it).
// The app is signed in with an app password, which does without the second
// step: switching that off takes a code as well as the account password.

import { useCallback, useEffect, useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Spinner,
  Switch,
  Tab,
  TabList,
  Text,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { Copy16Regular, Delete16Regular, Edit16Regular, Open16Regular } from "@fluentui/react-icons";
import { api, errorMessage } from "../lib/api";
import { LOCALE, tl } from "../lib/i18n";
import { onduraApi, onduraChanged, onduraSignIn, type OnduraAccount } from "../lib/ondura";
import { askUser } from "./confirm";

const useStyles = makeStyles({
  content: { display: "flex", flexDirection: "column", gap: "12px", minHeight: "320px", maxHeight: "65vh", overflowY: "auto" },
  row: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" },
  item: { display: "flex", gap: "10px", alignItems: "center", padding: "8px 10px", borderRadius: tokens.borderRadiusMedium, border: `1px solid ${tokens.colorNeutralStroke2}` },
  grow: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column" },
  muted: { color: tokens.colorNeutralForeground3 },
  secret: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase400, padding: "8px 10px", borderRadius: tokens.borderRadiusMedium, backgroundColor: tokens.colorNeutralBackground3, wordBreak: "break-all", userSelect: "all" },
  qr: { width: "180px", height: "180px", backgroundColor: "#fff", padding: "8px", borderRadius: tokens.borderRadiusMedium },
  codes: { display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "4px 16px", fontFamily: tokens.fontFamilyMonospace },
});

type Section = "profile" | "password" | "twostep" | "apps" | "passkeys";

const date = (unix: number) => (unix ? new Date(unix * 1000).toLocaleDateString(LOCALE, { dateStyle: "medium" }) : tl("nie"));

export function SecurityDialog({ account, onClose }: { account: OnduraAccount; onClose: () => void }) {
  const s = useStyles();
  const [section, setSection] = useState<Section>("profile");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const call = useCallback(<T,>(method: string, path: string, body?: unknown) => onduraApi<T>(account.key, method, path, "", body), [account.key]);
  const run = async (f: () => Promise<unknown>) => {
    try {
      setError(null);
      await f();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 620, width: "95vw" }}>
        <DialogBody>
          <DialogTitle>{tl("Ondura-Konto")}</DialogTitle>
          <DialogContent className={s.content}>
            <Text className={s.muted}>{account.email}</Text>
            <TabList selectedValue={section} onTabSelect={(_, d) => (setSection(d.value as Section), setError(null), setInfo(null))}>
              <Tab value="profile">{tl("Profil")}</Tab>
              <Tab value="twostep">{tl("Zwei-Schritt-Anmeldung")}</Tab>
              <Tab value="apps">{tl("App-Passwörter")}</Tab>
              <Tab value="passkeys">{tl("Passkeys")}</Tab>
              <Tab value="password">{tl("Passwort")}</Tab>
            </TabList>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {info && (
              <MessageBar intent="success">
                <MessageBarBody>{info}</MessageBarBody>
              </MessageBar>
            )}
            {section === "profile" && <ProfileForm call={call} run={run} onInfo={setInfo} />}
            {section === "twostep" && <TwoStep call={call} run={run} onInfo={setInfo} />}
            {section === "apps" && <AppPasswords call={call} run={run} />}
            {section === "passkeys" && <Passkeys account={account} call={call} run={run} />}
            {section === "password" && <Password account={account} call={call} run={run} onInfo={setInfo} />}
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={onClose}>
              {tl("Schließen")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

type Call = <T>(method: string, path: string, body?: unknown) => Promise<T>;
type Run = (f: () => Promise<unknown>) => Promise<void>;

function TwoStep({ call, run, onInfo }: { call: Call; run: Run; onInfo: (t: string | null) => void }) {
  const s = useStyles();
  const [status, setStatus] = useState<{ enabled: boolean; recoveryLeft: number } | null>(null);
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<{ secret: string; qr: string; uri: string } | null>(null);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const load = useCallback(() => run(async () => setStatus(await call<{ enabled: boolean; recoveryLeft: number }>("GET", "/security/2fa"))), [call, run]);
  useEffect(() => void load(), [load]);
  if (!status) return <Spinner />;
  if (recovery)
    return (
      <>
        <Text weight="semibold">{tl("Zwei-Schritt-Anmeldung ist eingeschaltet.")}</Text>
        <Text>{tl("Bewahren Sie diese Wiederherstellungscodes sicher auf. Jeder gilt einmal, falls Sie die App nicht zur Hand haben. Sie werden nur jetzt gezeigt.")}</Text>
        <div className={s.codes}>
          {recovery.map((c) => (
            <span key={c}>{c}</span>
          ))}
        </div>
        <Button icon={<Copy16Regular />} style={{ alignSelf: "flex-start" }} onClick={() => void navigator.clipboard.writeText(recovery.join("\n"))}>
          {tl("Codes kopieren")}
        </Button>
      </>
    );
  if (setup)
    return (
      <>
        <Text>{tl("Scannen Sie den Code mit Ihrer Authenticator-App (z. B. Microsoft Authenticator, Google Authenticator, 2FAS) oder geben Sie den Schlüssel dort ein.")}</Text>
        <div className={s.row} style={{ alignItems: "flex-start" }}>
          <img className={s.qr} alt={tl("QR-Code für die Authenticator-App")} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(setup.qr)}`} />
          <div className={s.grow} style={{ gap: 8 }}>
            <Text size={200} className={s.muted}>
              {tl("Schlüssel")}
            </Text>
            <div className={s.secret}>{setup.secret}</div>
            <Field label={tl("Code aus der App")}>
              <Input value={code} inputMode="numeric" maxLength={8} onChange={(_, d) => setCode(d.value.replace(/\s/g, ""))} autoFocus />
            </Field>
            <Button
              appearance="primary"
              disabled={code.length < 6}
              style={{ alignSelf: "flex-start" }}
              onClick={() =>
                void run(async () => {
                  const r = await call<{ recovery: string[] }>("POST", "/security/2fa/enable", { code });
                  setRecovery(r.recovery);
                  setSetup(null);
                  setCode("");
                  await load();
                })
              }
            >
              {tl("Einschalten")}
            </Button>
          </div>
        </div>
      </>
    );
  return (
    <>
      <Text>{status.enabled ? tl("Zwei-Schritt-Anmeldung ist eingeschaltet. Beim Anmelden im Browser fragt der Server nach einem Code aus Ihrer Authenticator-App. Noch {0} Wiederherstellungscodes.", status.recoveryLeft) : tl("Mit Zwei-Schritt-Anmeldung braucht man zum Anmelden außer dem Passwort einen Code aus einer Authenticator-App. Ondura und Mail-Apps melden sich dann über den Browser oder mit einem App-Passwort an.")}</Text>
      <Field label={tl("Ihr Passwort zur Bestätigung")}>
        <Input type="password" value={password} onChange={(_, d) => setPassword(d.value)} />
      </Field>
      {status.enabled && (
        <Field label={tl("Code aus der App oder ein Wiederherstellungscode")}>
          <Input value={code} autoComplete="one-time-code" maxLength={40} onChange={(_, d) => setCode(d.value)} />
        </Field>
      )}
      {status.enabled ? (
        <Button
          disabled={!password || code.trim().length < 6}
          style={{ alignSelf: "flex-start" }}
          onClick={() =>
            void run(async () => {
              if (!(await askUser(tl("Zwei-Schritt-Anmeldung wirklich ausschalten?"), tl("Ausschalten")))) return;
              await call("POST", "/security/2fa/disable", { password, code: code.trim() });
              setPassword("");
              setCode("");
              onInfo(tl("Zwei-Schritt-Anmeldung ist ausgeschaltet."));
              await load();
            })
          }
        >
          {tl("Ausschalten")}
        </Button>
      ) : (
        <Button
          appearance="primary"
          disabled={!password}
          style={{ alignSelf: "flex-start" }}
          onClick={() =>
            void run(async () => {
              setSetup(await call<{ secret: string; qr: string; uri: string }>("POST", "/security/2fa/begin", { password }));
              setPassword("");
            })
          }
        >
          {tl("Einrichten")}
        </Button>
      )}
    </>
  );
}

function AppPasswords({ call, run }: { call: Call; run: Run }) {
  const s = useStyles();
  const [data, setData] = useState<{ items: { id: string; name: string; created: number; lastUsed: number }[]; appPasswordsOnly: boolean; required?: boolean } | null>(null);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [made, setMade] = useState<{ name: string; password: string } | null>(null);
  const load = useCallback(() => run(async () => setData(await call("GET", "/security/app-passwords"))), [call, run]);
  useEffect(() => void load(), [load]);
  if (!data) return <Spinner />;
  return (
    <>
      <Text className={s.muted}>{tl("Ein App-Passwort gilt für ein Programm (z. B. ein Mail-Programm auf dem Telefon) statt Ihres Passworts. Es lässt sich jederzeit einzeln widerrufen.")}</Text>
      {made && (
        <MessageBar intent="success">
          <MessageBarBody>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span>{tl("App-Passwort für „{0}“ – es wird nur jetzt gezeigt:", made.name)}</span>
              <div className={s.secret}>{made.password}</div>
              <Button size="small" icon={<Copy16Regular />} style={{ alignSelf: "flex-start" }} onClick={() => void navigator.clipboard.writeText(made.password)}>
                {tl("Kopieren")}
              </Button>
            </div>
          </MessageBarBody>
        </MessageBar>
      )}
      <div className={s.row}>
        <Input style={{ flex: 1 }} value={name} placeholder={tl("Name, z. B. Telefon")} onChange={(_, d) => setName(d.value)} />
        <Input style={{ flex: 1 }} type="password" value={password} placeholder={tl("Ihr Kontopasswort")} autoComplete="current-password" onChange={(_, d) => setPassword(d.value)} />
        <Button
          appearance="primary"
          disabled={!name.trim() || !password}
          onClick={() =>
            void run(async () => {
              // The app is signed in with an app password itself; a further
              // one takes the account password (see the server's client-api.md).
              const r = await call<{ password: string }>("POST", "/security/app-password", { name: name.trim(), password });
              setMade({ name: name.trim(), password: r.password });
              setName("");
              setPassword("");
              await load();
            })
          }
        >
          {tl("Erstellen")}
        </Button>
      </div>
      <Text size={200} className={s.muted}>
        {tl("Ein neues App-Passwort braucht Ihr Kontopasswort. Konten ohne eigenes Passwort (Single Sign-on) erstellen es in der Web-App.")}
      </Text>
      {!data.items.length && <Text className={s.muted}>{tl("Noch keine App-Passwörter.")}</Text>}
      {data.items.map((p) => (
        <div key={p.id} className={s.item}>
          <div className={s.grow}>
            <Text>{p.name}</Text>
            <Text size={200} className={s.muted}>
              {tl("Erstellt: {0} · zuletzt benutzt: {1}", date(p.created), date(p.lastUsed))}
            </Text>
          </div>
          <Button size="small" appearance="subtle" icon={<Delete16Regular />} aria-label={tl("Widerrufen")} onClick={() => void run(async () => ((await askUser(tl("Das App-Passwort „{0}“ widerrufen? Programme damit können sich nicht mehr anmelden.", p.name), tl("Widerrufen"))) ? (await call("POST", "/security/app-password/delete", { id: p.id }), await load()) : undefined))} />
        </div>
      ))}
      <Switch checked={data.appPasswordsOnly} disabled={!!data.required} label={tl("Mail-Programme (IMAP, SMTP, Exchange) nur mit App-Passwörtern")} onChange={(_, d) => void run(async () => (await call("POST", "/security/app-passwords-only", { on: d.checked }), await load()))} />
    </>
  );
}

function Passkeys({ account, call, run }: { account: OnduraAccount; call: Call; run: Run }) {
  const s = useStyles();
  const [list, setList] = useState<{ id: number; name: string; created: number; lastUsed: number }[] | null>(null);
  const load = useCallback(() => run(async () => setList((await call<{ passkeys: { id: number; name: string; created: number; lastUsed: number }[] }>("GET", "/passkeys")).passkeys)), [call, run]);
  useEffect(() => void load(), [load]);
  if (!list) return <Spinner />;
  return (
    <>
      <Text className={s.muted}>{tl("Mit einem Passkey melden Sie sich im Browser per Fingerabdruck, Gesicht oder Geräte-PIN an, ohne Passwort. Passkeys gehören zur Adresse Ihres Servers; hinzufügen und entfernen lassen sie sich deshalb im Browser.")}</Text>
      <Button icon={<Open16Regular />} style={{ alignSelf: "flex-start" }} onClick={() => void api.openExternal(`${account.server}/mail`)}>
        {tl("Passkeys im Browser verwalten")}
      </Button>
      {!list.length && <Text className={s.muted}>{tl("Noch keine Passkeys.")}</Text>}
      {list.map((p) => (
        <div key={p.id} className={s.item}>
          <div className={s.grow}>
            <Text>{p.name}</Text>
            <Text size={200} className={s.muted}>
              {tl("Erstellt: {0} · zuletzt benutzt: {1}", date(p.created), date(p.lastUsed))}
            </Text>
          </div>
          <Button
            size="small"
            appearance="subtle"
            icon={<Edit16Regular />}
            aria-label={tl("Umbenennen")}
            onClick={() => {
              const name = prompt(tl("Neuer Name"), p.name)?.trim();
              if (name) void run(async () => (await call("POST", "/passkeys/rename", { id: p.id, name }), await load()));
            }}
          />
        </div>
      ))}
    </>
  );
}

function Password({ account, call, run, onInfo }: { account: OnduraAccount; call: Call; run: Run; onInfo: (t: string | null) => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const ok = current && next.length >= 8 && next === again;
  return (
    <>
      <Field label={tl("Aktuelles Passwort")}>
        <Input type="password" value={current} onChange={(_, d) => setCurrent(d.value)} />
      </Field>
      <Field label={tl("Neues Passwort")} hint={tl("Mindestens 8 Zeichen")}>
        <Input type="password" value={next} onChange={(_, d) => setNext(d.value)} />
      </Field>
      <Field label={tl("Neues Passwort wiederholen")} validationMessage={again && next !== again ? tl("Die Passwörter stimmen nicht überein.") : undefined}>
        <Input type="password" value={again} onChange={(_, d) => setAgain(d.value)} />
      </Field>
      <Button
        appearance="primary"
        disabled={!ok}
        style={{ alignSelf: "flex-start" }}
        onClick={() =>
          void run(async () => {
            await call("POST", "/password", { current, new: next });
            // Signed in with the password itself (not an app password): sign in again with the new one.
            const still = await call("GET", "/me").then(
              () => true,
              () => false,
            );
            if (!still) {
              await onduraSignIn(account.server, account.email, next);
              onduraChanged();
            }
            setCurrent("");
            setNext("");
            setAgain("");
            onInfo(tl("Das Passwort ist geändert. Ondura bleibt angemeldet; andere Programme brauchen das neue Passwort."));
          })
        }
      >
        {tl("Passwort ändern")}
      </Button>
    </>
  );
}

interface Profile {
  title: string;
  department: string;
  office: string;
  phone: string;
  mobile: string;
  manager: string;
}

/** What colleagues see in the address book and the organization chart. */
function ProfileForm({ call, run, onInfo }: { call: Call; run: Run; onInfo: (t: string | null) => void }) {
  const s = useStyles();
  const [p, setP] = useState<Profile | null>(null);
  useEffect(() => void run(async () => setP({ title: "", department: "", office: "", phone: "", mobile: "", manager: "", ...(await call<Partial<Profile>>("GET", "/profile")) })), [call, run]);
  if (!p) return <Spinner />;
  const field = (k: keyof Profile, label: string, type: "text" | "tel" | "email" = "text") => (
    <Field label={label}>
      <Input type={type} value={p[k]} maxLength={120} onChange={(_, d) => setP({ ...p, [k]: d.value })} />
    </Field>
  );
  return (
    <>
      <Text className={s.muted}>{tl("Was Kolleginnen und Kollegen im Adressbuch und im Organigramm sehen.")}</Text>
      {field("title", tl("Position"))}
      {field("department", tl("Abteilung"))}
      {field("office", tl("Büro"))}
      {field("phone", tl("Telefon"), "tel")}
      {field("mobile", tl("Mobiltelefon"), "tel")}
      {/* The manager is set by an administrator; shown, not editable. */}
      <Field label={tl("Vorgesetzte Person")} hint={tl("Wird von einem Administrator festgelegt.")}>
        <Input value={p.manager || "—"} readOnly />
      </Field>
      <Button appearance="primary" style={{ alignSelf: "flex-start" }} onClick={() => void run(async () => (await call("POST", "/profile", p), onInfo(tl("Profil gespeichert."))))}>
        {tl("Speichern")}
      </Button>
    </>
  );
}
