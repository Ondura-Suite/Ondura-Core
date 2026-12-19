// Apps that only work with an Ondura Server (Meet, Sites, Forms, Archive,
// Drive): without a signed-in Ondura account they open to this page alone,
// with the sign-in, instead of empty or broken content.

import { useEffect, useState } from "react";
import { Button, Text, makeStyles, tokens } from "@fluentui/react-components";
import { LockClosed16Regular } from "@fluentui/react-icons";
import { onduraAccounts, type OnduraAccount } from "../lib/ondura";
import { tl } from "../lib/i18n";
import { suiteApp } from "../suite";
import { CloudSignInDialog } from "./cloud";

/** The primary Ondura account; `undefined` while it is looked up. Follows sign-ins and sign-outs of every window. */
export function useOnduraAccount(): OnduraAccount | null | undefined {
  const [account, setAccount] = useState<OnduraAccount | null | undefined>(undefined);
  useEffect(() => {
    const load = () => void onduraAccounts().then((l) => setAccount(l[0] ?? null));
    load();
    const onStorage = (e: StorageEvent) => e.key === "ondura.accounts.changed" && load();
    window.addEventListener("ondura-accounts-changed", load);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("ondura-accounts-changed", load);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return account;
}

const useStyles = makeStyles({
  root: { flex: 1, minHeight: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: "24px", overflowY: "auto" },
  card: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "12px",
    maxWidth: "480px",
    padding: "36px 40px 32px",
    textAlign: "center",
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    boxShadow: tokens.shadow8,
  },
  badge: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    padding: "3px 10px",
    borderRadius: tokens.borderRadiusCircular,
    backgroundColor: tokens.colorNeutralBackground3,
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase200,
  },
  body: { textAlign: "center" },
  muted: { textAlign: "center", color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  button: { marginTop: "8px" },
});

/** The page a server app shows while no Ondura account is signed in. */
export function OnduraRequired({ app }: { app: string }) {
  const s = useStyles();
  const [signIn, setSignIn] = useState(false);
  const a = suiteApp(app);
  return (
    <div className={s.root}>
      <div className={s.card} role="region" aria-label={tl("Anmeldung erforderlich")}>
        {a?.logo && <img src={a.logo} alt="" width={72} height={72} />}
        <span className={s.badge}>
          <LockClosed16Regular />
          {tl("Anmeldung erforderlich")}
        </span>
        <Text size={500} weight="semibold">
          {tl("Bitte melden Sie sich am Ondura Server an")}
        </Text>
        <Text className={s.body}>{tl("{0} arbeitet mit Ihrem Ondura Server. Um diese App zu nutzen, melden Sie sich mit Ihrem Ondura-Konto an.", a?.name ?? tl("Diese App"))}</Text>
        {a && <Text className={s.muted}>{a.description}</Text>}
        <Button className={s.button} appearance="primary" size="large" onClick={() => setSignIn(true)}>
          {tl("Am Ondura Server anmelden")}
        </Button>
        <Text className={s.muted}>{tl("Ihr Konto erhalten Sie von der Verwaltung Ihres Ondura Servers.")}</Text>
      </div>
      <CloudSignInDialog open={signIn} initial="ondura" onClose={() => setSignIn(false)} onSignedIn={() => window.dispatchEvent(new Event("ondura-accounts-changed"))} />
    </div>
  );
}
