// The sign-in card on the start page: the Ondura account first, a
// Microsoft account besides, or carrying on without an account (everything
// works locally then).

import { useEffect, useState } from "react";
import { Button, Text, makeStyles, tokens } from "@fluentui/react-components";
import { Dismiss16Regular } from "@fluentui/react-icons";
import { onduraAccounts } from "../lib/ondura";
import { accountsChanged } from "../lib/cloud";
import { tl } from "../lib/i18n";
import { CloudSignInDialog } from "./cloud";

const DISMISSED = "ondura.welcome.dismissed";

const useStyles = makeStyles({
  card: {
    display: "flex",
    alignItems: "center",
    gap: "20px",
    maxWidth: "1100px",
    boxSizing: "border-box",
    marginBottom: "24px",
    padding: "18px 20px",
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    boxShadow: tokens.shadow4,
  },
  logo: { width: "48px", height: "48px", flexShrink: 0 },
  text: { flex: 1, display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  actions: { display: "flex", gap: "8px", flexWrap: "wrap", justifyContent: "flex-end" },
});

export function WelcomeCard() {
  const s = useStyles();
  const [show, setShow] = useState(false);
  const [signIn, setSignIn] = useState<null | "ondura" | "work">(null);
  useEffect(() => {
    const check = () => {
      let dismissed = false;
      try {
        dismissed = localStorage.getItem(DISMISSED) === "1";
      } catch {
        /* ignore */
      }
      void onduraAccounts().then((l) => setShow(!dismissed && l.length === 0));
    };
    check();
    window.addEventListener("ondura-accounts-changed", check);
    return () => window.removeEventListener("ondura-accounts-changed", check);
  }, []);
  const dismiss = () => {
    try {
      localStorage.setItem(DISMISSED, "1");
    } catch {
      /* ignore */
    }
    setShow(false);
  };
  return (
    <>
      {show && (
        <section className={s.card} data-surface="bar" aria-label={tl("Anmelden")}>
          <img src="/ondura.svg" alt="" className={s.logo} />
          <div className={s.text}>
            <Text weight="semibold" size={400}>
              {tl("Mit Ihrem Ondura-Konto anmelden")}
            </Text>
            <Text className={s.muted}>{tl("Mail, Dateien und Ondura Meet Ihres Ondura Servers in allen Apps. Ohne Konto funktioniert Ondura ebenso, Ihre Dateien bleiben dann auf diesem PC.")}</Text>
          </div>
          <div className={s.actions}>
            <Button appearance="primary" onClick={() => setSignIn("ondura")}>
              {tl("Mit Ondura-Konto anmelden")}
            </Button>
            <Button onClick={() => setSignIn("work")}>{tl("Mit Microsoft anmelden")}</Button>
            <Button appearance="subtle" icon={<Dismiss16Regular />} onClick={dismiss}>
              {tl("Ohne Konto weiter")}
            </Button>
          </div>
        </section>
      )}
      <CloudSignInDialog open={signIn !== null} initial={signIn ?? "ondura"} onClose={() => setSignIn(null)} onSignedIn={(a) => (accountsChanged(), !a.ondura && dismiss())} />
    </>
  );
}
