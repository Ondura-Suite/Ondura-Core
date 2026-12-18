// The window of a call coming in (src-tauri/src/call_popup.rs): a small
// window in the bottom right corner of the screen, above all others, with
// the caller's picture and buttons to answer (with video too for a video
// call) or decline, like the call card inside the Meet window. The Rust
// side passes the call as `__ONDURA_RING__`; answering opens the Meet
// window, which joins the call.

import { useEffect } from "react";
import { Button, Text, Tooltip, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { Call20Filled, CallEnd20Filled, Dismiss16Regular, Video20Filled } from "@fluentui/react-icons";
import { invoke } from "@tauri-apps/api/core";
import { PersonAvatar } from "../mail/personPhoto";
import { AppTile, suiteApp } from "../../suite";
import { tl } from "../../lib/i18n";

type Ring = { call: number; chat: number; name: string; email: string; video: boolean; group: string };

const useStyles = makeStyles({
  root: {
    height: "100vh",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    overflow: "hidden",
    userSelect: "none",
    cursor: "default",
  },
  head: { display: "flex", alignItems: "center", gap: "8px", padding: "6px 6px 0 14px", height: "30px", boxSizing: "border-box" },
  app: { flex: 1, color: tokens.colorNeutralForeground3, pointerEvents: "none" },
  body: { flex: 1, display: "flex", alignItems: "center", gap: "12px", padding: "0 16px 6px 16px" },
  who: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "2px" },
  btn: { minWidth: "42px", width: "42px", height: "42px", borderRadius: "21px", flexShrink: 0 },
  ok: { backgroundColor: "#13a10e", color: "#fff", ":hover": { backgroundColor: "#0e8a0b", color: "#fff" }, ":hover:active": { backgroundColor: "#0c780a", color: "#fff" } },
  no: { backgroundColor: "#c4314b", color: "#fff", ":hover": { backgroundColor: "#a5283f", color: "#fff" }, ":hover:active": { backgroundColor: "#8f2236", color: "#fff" } },
});

export function RingWindow() {
  const s = useStyles();
  const ring = (window as { __ONDURA_RING__?: Ring }).__ONDURA_RING__;
  const meet = suiteApp("meet");

  const answer = (video: boolean) => ring && void invoke("meet_ring_answer", { call: ring.call, video }).catch(console.warn);
  const decline = () => ring && void invoke("meet_ring_decline", { call: ring.call }).catch(console.warn);
  const dismiss = () => ring && void invoke("meet_ring_dismiss", { call: ring.call }).catch(console.warn);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && dismiss();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!ring) return null;
  const what = ring.video ? tl("Videoanruf") : tl("Anruf");
  return (
    <div className={s.root} role="alertdialog" aria-label={tl("Eingehender Anruf")}>
      <div className={s.head} data-tauri-drag-region>
        {meet && <AppTile app={meet} size={16} />}
        <Text size={200} className={s.app}>
          {meet?.name ?? tl("Ondura Meet")}
        </Text>
        <Tooltip content={tl("Schließen")} relationship="label">
          <Button appearance="subtle" size="small" icon={<Dismiss16Regular />} onClick={dismiss} />
        </Tooltip>
      </div>
      <div className={s.body}>
        <PersonAvatar email={ring.email || null} name={ring.name} size={56} />
        <div className={s.who}>
          <Text weight="semibold" size={400} truncate wrap={false} block>
            {ring.name || what}
          </Text>
          <Text size={200} truncate wrap={false} block style={{ color: tokens.colorNeutralForeground3 }}>
            {ring.group ? `${what} · ${ring.group}` : what}
          </Text>
        </div>
        {ring.video && (
          <Tooltip content={tl("Mit Video annehmen")} relationship="label">
            <Button className={mergeClasses(s.btn, s.ok)} icon={<Video20Filled />} onClick={() => answer(true)} />
          </Tooltip>
        )}
        <Tooltip content={tl("Annehmen")} relationship="label">
          <Button className={mergeClasses(s.btn, s.ok)} icon={<Call20Filled />} onClick={() => answer(false)} />
        </Tooltip>
        <Tooltip content={tl("Ablehnen")} relationship="label">
          <Button className={mergeClasses(s.btn, s.no)} icon={<CallEnd20Filled />} onClick={decline} />
        </Tooltip>
      </div>
    </div>
  );
}
