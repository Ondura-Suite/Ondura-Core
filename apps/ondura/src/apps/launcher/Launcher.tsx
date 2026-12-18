import { useEffect, useState } from "react";
import { splashDone } from "../../shell/splash";
import { Badge, Text, Tooltip, makeStyles, tokens } from "@fluentui/react-components";
import { AppTile, SUITE_APPS, suiteApp } from "../../suite";
import { api } from "../../lib/api";
import { SuiteHeader } from "../../shell/SuiteHeader";
import { tl } from "../../lib/i18n";
import { WelcomeCard } from "../../shell/onduraWelcome";
import { RecentCard } from "./RecentCard";

const useStyles = makeStyles({
  root: { height: "100vh", display: "flex", flexDirection: "column", backgroundColor: tokens.colorNeutralBackground2 },
  main: { flex: 1, overflow: "auto", padding: "28px 40px" },
  hello: { fontSize: tokens.fontSizeHero700, fontWeight: tokens.fontWeightSemibold, marginBottom: "16px", display: "block" },
  // Office-like app row: small tiles with logo and short name; the
  // description shows as a tooltip so the start page stays compact and the
  // recent files are visible without scrolling.
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))", gap: "8px", maxWidth: "1100px" },
  card: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "8px",
    padding: "14px 6px 10px",
    borderRadius: tokens.borderRadiusLarge,
    border: "1px solid transparent",
    backgroundColor: "transparent",
    cursor: "pointer",
    fontFamily: "inherit",
    color: tokens.colorNeutralForeground1,
    ":hover": { backgroundColor: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorNeutralStroke2}`, boxShadow: tokens.shadow4 },
    ":focus-visible": { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: "-2px" },
    ":disabled": { cursor: "default", opacity: 0.6, boxShadow: "none" },
  },
  name: {
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
    maxWidth: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  soon: { position: "absolute", top: "4px", right: "4px" },
  center: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "12px",
    color: tokens.colorNeutralForeground2,
  },
});

/** Start page of the suite (shown when no `--app` is given). */
export function Launcher() {
  const s = useStyles();
  const hour = new Date().getHours();
  useEffect(splashDone, []);
  const [installed, setInstalled] = useState<string[] | null>(null);
  useEffect(() => {
    api.installedApps().then(setInstalled, () => setInstalled(null));
  }, []);
  const apps = SUITE_APPS.filter((a) => !installed || installed.includes(a.id));
  const greeting = hour < 11 ? tl("Guten Morgen") : hour < 18 ? tl("Guten Tag") : tl("Guten Abend");
  return (
    <div className={s.root}>
      <SuiteHeader appName={tl("Ondura")} logo="/ondura.svg" />
      <main className={s.main}>
        <Text className={s.hello}>{greeting}</Text>
        <WelcomeCard />
        <div className={s.grid}>
          {apps.map((app) => (
            <Tooltip key={app.id} relationship="description" withArrow content={`${app.name}: ${app.description}`}>
              <button className={s.card} disabled={!app.available} onClick={() => api.openApp(app.id)} aria-label={app.name}>
                <AppTile app={app} size={40} />
                <span className={s.name}>{app.short}</span>
                {!app.available && (
                  <Badge className={s.soon} appearance="tint" color="informative" size="extra-small" title={tl("In Entwicklung")} />
                )}
              </button>
            </Tooltip>
          ))}
        </div>
        <RecentCard />
      </main>
    </div>
  );
}

/** Placeholder for suite apps that are not built yet. */
export function ComingSoon({ appId }: { appId: string }) {
  const s = useStyles();
  const app = suiteApp(appId) ?? SUITE_APPS[0];
  useEffect(splashDone, []);
  return (
    <div className={s.root}>
      <SuiteHeader appName={app.name} logo={app.logo ?? "/ondura.svg"} />
      <div className={s.center}>
        <AppTile app={app} size={72} />
        <Text size={600} weight="semibold">{app.name}</Text>
        <Text>{tl("Diese App ist noch in Entwicklung.")}</Text>
      </div>
    </div>
  );
}
