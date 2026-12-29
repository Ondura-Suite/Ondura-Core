import { useEffect, useState } from "react";
import { splashDone } from "../../shell/splash";
import { Badge, Text, Tooltip, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { AppTile, SUITE_APPS, suiteApp } from "../../suite";
import { api } from "../../lib/api";
import { SuiteHeader } from "../../shell/SuiteHeader";
import { tl } from "../../lib/i18n";
import { WelcomeCard } from "../../shell/onduraWelcome";
import { RecentCard } from "./RecentCard";

const useStyles = makeStyles({
  root: { height: "100vh", display: "flex", flexDirection: "column", backgroundColor: tokens.colorNeutralBackground3 },
  main: { flex: 1, overflow: "auto", padding: "28px 40px" },
  hello: { fontSize: tokens.fontSizeHero700, fontWeight: tokens.fontWeightSemibold, marginBottom: "16px", display: "block" },
  // App tiles like the web hub (a bit smaller): logo and short name; the
  // description shows as a tooltip so the start page stays compact and the
  // recent files are visible without scrolling.
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(132px, 1fr))", gap: "14px", maxWidth: "1100px" },
  card: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "12px",
    padding: "22px 8px 16px",
    borderRadius: tokens.borderRadiusXLarge,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow2,
    cursor: "pointer",
    fontFamily: "inherit",
    color: tokens.colorNeutralForeground1,
    ":hover": { border: `1px solid ${tokens.colorBrandStroke2}`, boxShadow: tokens.shadow8 },
    ":focus-visible": { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: "-2px" },
    ":disabled": { cursor: "default", opacity: 0.6, boxShadow: "none" },
  },
  name: {
    fontSize: tokens.fontSizeBase300,
    fontWeight: tokens.fontWeightSemibold,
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
        <div className={s.grid} data-list="apps" data-moves="grid">
          {apps.map((app) => (
            <Tooltip key={app.id} relationship="description" withArrow content={`${app.name}: ${app.description}`}>
              <button className={mergeClasses("nx-lift", s.card)} data-row={app.id} disabled={!app.available} onClick={() => api.openApp(app.id)} aria-label={app.name}>
                <AppTile app={app} size={54} />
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
