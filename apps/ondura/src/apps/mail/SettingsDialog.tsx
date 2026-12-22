import { useEffect, useRef, useState } from "react";
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Dropdown, Field, Option, Input, MessageBar, MessageBarBody, Switch, Tab, TabList, Text, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { UNDO_CHOICES, setUndoSeconds, undoSeconds } from "./undoSend";
import { SpinButton } from "../../shell/SpinButton";
import type { Account, AppSettings, Folder, MailRule } from "../../lib/types";
import { RulesEditor } from "./RulesEditor";
import { SmimeSettings } from "./SmimeSettings";
import { CertificateTrust } from "./CertificateTrust";
import { certTargets } from "../../lib/certs";
import { api, errorMessage } from "../../lib/api";
import { sanitizeHtml } from "../../lib/html";
import { QuotaInfo } from "./MailExtras";
import { tl } from "../../lib/i18n";
import { ArrowDown16Regular, ArrowUp16Regular } from "@fluentui/react-icons";
import { LanguagePicker } from "../../shell/language";
import { AppearancePicker } from "../../shell/appearance";
import { ProfilePhoto, hasProfilePhoto } from "./ProfilePhoto";
import { CategoriesDialog } from "./Categories";
import { onduraApi, onduraFor, type OnduraAccount } from "../../lib/ondura";

const useStyles = makeStyles({
  surface: { maxWidth: "760px", width: "90vw" },
  body: { display: "flex", flexDirection: "column", gap: "14px", minHeight: "380px", paddingTop: "8px" },
  accounts: { display: "grid", gridTemplateColumns: "220px 1fr", gap: "16px", minHeight: "340px" },
  accountList: { display: "flex", flexDirection: "column", gap: "2px", borderRight: `1px solid ${tokens.colorNeutralStroke2}`, paddingRight: "8px" },
  accountItem: {
    textAlign: "left",
    padding: "8px 10px",
    borderRadius: tokens.borderRadiusMedium,
    border: "none",
    background: "transparent",
    cursor: "pointer",
    fontFamily: "inherit",
    color: tokens.colorNeutralForeground1,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  accountSelected: { backgroundColor: tokens.colorBrandBackground2, fontWeight: tokens.fontWeightSemibold },
  form: { display: "flex", flexDirection: "column", gap: "12px" },
  signature: {
    minHeight: "110px",
    maxHeight: "200px",
    overflowY: "auto",
    contain: "paint",
    padding: "8px 10px",
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusMedium,
    outline: "none",
    fontSize: tokens.fontSizeBase300,
    ":focus": { border: `1px solid ${tokens.colorBrandStroke1}` },
  },
  row: { display: "flex", gap: "8px", flexWrap: "wrap" },
});

export interface SettingsDialogProps {
  open: boolean;
  accounts: Account[];
  initialAccountId?: string | null;
  onClose: () => void;
  onAccountsChanged: () => void;
  onRemoveAccount: (a: Account) => void;
  /** Moves an account `by` places up (-1) or down (1) in the list. */
  onMoveAccount?: (a: Account, by: number) => void;
  onReauth: (a: Account) => void;
  onSettingsChanged: (s: AppSettings) => void;
  /** The category list was edited. */
  onCategoriesChanged?: () => void;
  folders: Folder[];
  initialTab?: "general" | "accounts" | "rules" | "smime";
}

export function SettingsDialog(p: SettingsDialogProps) {
  const s = useStyles();
  const [tab, setTab] = useState<"general" | "accounts" | "rules" | "smime">("general");
  const [categories, setCategories] = useState(false);
  const [rules, setRules] = useState<MailRule[] | null>(null);
  const [ruleId, setRuleId] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showCerts, setShowCerts] = useState(false);
  const signature = useRef<HTMLDivElement>(null);
  // An account on an Ondura Server keeps its signature there too (the web app shows the same one).
  const [ondura, setOndura] = useState<OnduraAccount | null>(null);

  useEffect(() => {
    if (!p.open) return;
    setError(null);
    api.getSettings().then(setSettings).catch((e) => setError(errorMessage(e)));
    api.rules().then((r) => (setRules(r), setRuleId(r[0]?.id ?? null))).catch(() => setRules([]));
    if (p.initialTab) setTab(p.initialTab);
    if (p.initialAccountId) {
      setTab("accounts");
      setAccountId(p.initialAccountId);
    } else {
      setAccountId((id) => id ?? p.accounts[0]?.id ?? null);
    }
  }, [p.open, p.initialAccountId, p.accounts]);

  const account = p.accounts.find((a) => a.id === accountId) ?? null;

  useEffect(() => {
    setDisplayName(account?.displayName ?? "");
    if (signature.current) signature.current.innerHTML = account?.signature ? sanitizeHtml(account.signature) : "";
    let live = true;
    setOndura(null);
    void onduraFor(account?.email).then(async (o) => {
      if (!live || !o?.mail) return;
      setOndura(o);
      const r = await onduraApi<{ signatures?: Record<string, string> }>(o.key, "GET", "/settings").catch(() => null);
      const server = r?.signatures?.[""];
      if (live && server && signature.current) signature.current.innerHTML = sanitizeHtml(server);
    });
    return () => {
      live = false;
    };
  }, [account, tab]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      if (settings) {
        await api.saveSettings(settings);
        p.onSettingsChanged(settings);
      }
      if (rules) await api.saveRules(rules);
      if (account) {
        const sig = signature.current?.innerHTML.trim() ?? "";
        const empty = !signature.current?.textContent?.trim() && !sig.includes("<img");
        await api.updateAccount(account.id, { displayName: displayName.trim() || account.email, signature: empty ? null : sig });
        if (ondura) await onduraApi(ondura.key, "POST", "/signature", {}, { address: "", html: empty ? "" : sig });
        p.onAccountsChanged();
      }
      p.onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const set = <K extends keyof AppSettings>(k: K, v: AppSettings[K]) => setSettings((x) => (x ? { ...x, [k]: v } : x));

  return (
    <>
    <Dialog open={p.open} onOpenChange={(_, d) => !d.open && p.onClose()}>
      <DialogSurface className={s.surface}>
        <DialogBody>
          <DialogTitle>{tl("Einstellungen")}</DialogTitle>
          <DialogContent>
            <TabList selectedValue={tab} onTabSelect={(_, d) => setTab(d.value as "general" | "accounts" | "rules" | "smime")}>
              <Tab value="general">{tl("Allgemein")}</Tab>
              <Tab value="accounts">{tl("Konten")}</Tab>
              <Tab value="rules">{tl("Regeln")}</Tab>
              <Tab value="smime">{tl("S/MIME")}</Tab>
            </TabList>
            <div className={s.body}>
              {tab === "general" && settings && (
                <>
                  <Field label={tl("Alle Ordner synchronisieren alle (Minuten)")} hint={tl("Der Posteingang wird zusätzlich sofort (IMAP IDLE) bzw. jede Minute aktualisiert.")}>
                    <SpinButton
                      value={settings.syncIntervalMinutes}
                      min={1}
                      max={120}
                      onChange={(_, d) => set("syncIntervalMinutes", Math.max(1, Math.min(120, Number(d.value ?? d.displayValue) || 5)))}
                      style={{ width: 120 }}
                    />
                  </Field>
                  <LanguagePicker />
                  <AppearancePicker />
                  <Field label={tl("Farbkategorien")}>
                    <div>
                      <Button onClick={() => setCategories(true)}>{tl("Kategorien verwalten …")}</Button>
                    </div>
                  </Field>
                  <UndoSendField />
                  <Switch checked={settings.notifications} onChange={(_, d) => set("notifications", d.checked)} label={tl("Benachrichtigung bei neuen E-Mails")} />
                  <Switch
                    checked={settings.runInBackground}
                    onChange={(_, d) => set("runInBackground", d.checked)}
                    label={tl("Nach dem Schließen im Infobereich weiterlaufen")}
                  />
                  <Switch
                    checked={settings.loadRemoteImages}
                    onChange={(_, d) => set("loadRemoteImages", d.checked)}
                    label={tl("Externe Bilder in E-Mails immer laden")}
                  />
                  {!settings.keyringAvailable && (
                    <MessageBar intent="warning">
                      <MessageBarBody>
                        {tl("Kein Schlüsselbund des Betriebssystems gefunden. Passwörter werden in einer nur für Sie lesbaren Datei gespeichert. Installieren Sie z. B. GNOME Keyring oder KWallet für mehr Sicherheit.")}
                      </MessageBarBody>
                    </MessageBar>
                  )}
                </>
              )}

              {tab === "accounts" && (
                <div className={s.accounts}>
                  <div className={s.accountList}>
                    {p.accounts.map((a) => (
                      <button
                        key={a.id}
                        className={mergeClasses(s.accountItem, a.id === accountId && s.accountSelected)}
                        onClick={() => setAccountId(a.id)}
                        title={a.email}
                      >
                        {a.email}
                      </button>
                    ))}
                    {account && p.onMoveAccount && p.accounts.length > 1 && (
                      <div style={{ display: "flex", gap: 4, marginTop: 8 }}>
                        {([[-1, tl("Nach oben"), <ArrowUp16Regular key="u" />], [1, tl("Nach unten"), <ArrowDown16Regular key="d" />]] as const).map(([by, label, icon]) => {
                          const i = p.accounts.findIndex((a) => a.id === account.id);
                          return (
                            <Button key={by} size="small" appearance="subtle" icon={icon} title={label} aria-label={label} disabled={i + by < 0 || i + by >= p.accounts.length} onClick={() => p.onMoveAccount?.(account, by)} />
                          );
                        })}
                      </div>
                    )}
                  </div>
                  {account ? (
                    <div className={s.form}>
                      <div>
                        <Text weight="semibold" block>{account.email}</Text>
                        <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>{accountType(account)}</Text>
                      </div>
                      {hasProfilePhoto(account) && <ProfilePhoto account={account} onError={setError} />}
                      <Field label={tl("Anzeigename")} hint={tl("Wird Empfängern als Absender angezeigt")}>
                        <Input value={displayName} onChange={(_, d) => setDisplayName(d.value)} />
                      </Field>
                      <Field label={tl("Signatur")} hint={ondura ? tl("Wird an neue Nachrichten und Antworten angehängt und auf dem Ondura Server gespeichert, auch für die Web-App") : tl("Wird an neue Nachrichten und Antworten angehängt")}>
                        <div ref={signature} className={s.signature} contentEditable suppressContentEditableWarning role="textbox" aria-multiline />
                      </Field>
                      <div className={s.row}>
                        <Button onClick={() => p.onReauth(account)}>
                          {account.kind.type === "graph" ? tl("Erneut bei Microsoft anmelden") : tl("Passwort ändern")}
                        </Button>
                        {certTargets(account.kind).length > 0 && (
                          <Button appearance="subtle" onClick={() => setShowCerts((v) => !v)}>{tl("Serverzertifikate")}</Button>
                        )}
                        <Button appearance="subtle" onClick={() => p.onRemoveAccount(account)}>{tl("Konto entfernen")}</Button>
                      </div>
                      {account.kind.type !== "dav" && <QuotaInfo key={`q-${account.id}`} accountId={account.id} />}
                      {showCerts && <CertificateTrust key={account.id} targets={certTargets(account.kind)} onTrusted={() => api.syncAccount(account.id).catch(() => {})} />}
                    </div>
                  ) : (
                    <Text>{tl("Kein Konto vorhanden.")}</Text>
                  )}
                </div>
              )}

              {tab === "smime" && <SmimeSettings />}
              {tab === "rules" && rules && (
                <RulesEditor rules={rules} onChange={setRules} selectedId={ruleId} onSelect={setRuleId} accounts={p.accounts} folders={p.folders} />
              )}

              {error && (
                <MessageBar intent="error">
                  <MessageBarBody>{error}</MessageBarBody>
                </MessageBar>
              )}
            </div>
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={p.onClose}>{tl("Abbrechen")}</Button>
            <Button appearance="primary" disabled={saving} onClick={save}>{tl("Speichern")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
    {categories && <CategoriesDialog onClose={() => setCategories(false)} onChanged={() => p.onCategoriesChanged?.()} />}
    </>
  );
}

/** Kind of account and its server, e.g. "Ondura Server · mail.example.com". */
function accountType(a: Account): string {
  const host = (url: string) => url.replace(/^\w+:\/\//, "").replace(/[/:].*$/, "");
  switch (a.kind.type) {
    case "graph":
      return "Microsoft 365";
    case "ews":
      return `${a.kind.product === "ondura-server" ? "Ondura Server" : "Exchange"} · ${host(a.kind.url)}`;
    case "dav":
      return `CalDAV/CardDAV · ${host(a.kind.url)}`;
    default:
      return `IMAP · ${a.kind.imapHost}`;
  }
}

/** "Undo send": how long a message waits before it goes out. */
function UndoSendField() {
  const [secs, setSecs] = useState(undoSeconds);
  return (
    <Field label={tl("Senden rückgängig machen")} hint={tl("So lange wartet eine Nachricht, bevor sie gesendet wird – Zeit für „Rückgängig“.")}>
      <Dropdown
        value={secs ? tl("{0} Sekunden", secs) : tl("Aus")}
        selectedOptions={[String(secs)]}
        onOptionSelect={(_, d) => {
          const n = Number(d.optionValue);
          setUndoSeconds(n);
          setSecs(n);
        }}
        style={{ minWidth: 160, width: 160 }}
      >
        {UNDO_CHOICES.map((n) => (
          <Option key={n} value={String(n)}>
            {n ? tl("{0} Sekunden", n) : tl("Aus")}
          </Option>
        ))}
      </Dropdown>
    </Field>
  );
}
