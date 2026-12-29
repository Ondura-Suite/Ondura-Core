// The window of a call coming in (src-tauri/src/call_popup.rs): a small
// window in the bottom right corner of the screen, above all others, with
// the caller's picture and buttons to answer (with video too for a video
// call) or decline: the caller's picture large in the middle, on a
// blurred copy of it, like a phone's call screen. The Rust
// side passes the call as `__ONDURA_RING__`; answering opens the Meet
// window, which joins the call.

import { useEffect, type CSSProperties } from "react";
import { Button, Text, Tooltip, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { Call20Filled, CallEnd20Filled, Dismiss16Regular, Video20Filled } from "@fluentui/react-icons";
import { invoke } from "@tauri-apps/api/core";
import { PersonAvatar, usePersonPhoto } from "../mail/personPhoto";
import { AppTile, suiteApp } from "../../suite";
import { tl } from "../../lib/i18n";

type Ring = { call: number; chat: number; name: string; email: string; video: boolean; group: string };

const useStyles = makeStyles({
  root: { position: "relative", height: "100vh", overflow: "hidden", display: "flex", flexDirection: "column", color: "#fff", backgroundColor: "#16181f", userSelect: "none", cursor: "default" },
  // The caller's picture, large and blurred, behind everything (like a lock screen).
  backdrop: { position: "absolute", inset: "-40px", backgroundSize: "cover", backgroundPosition: "center", filter: "blur(28px) brightness(0.5) saturate(1.2)", pointerEvents: "none" },
  // Without a picture: the accent colour, dark.
  plain: { position: "absolute", inset: 0, pointerEvents: "none", background: `radial-gradient(circle at 50% 38%, ${tokens.colorBrandBackground} 0%, #1b1e2b 72%)`, opacity: 0.85 },
  head: { position: "relative", display: "flex", alignItems: "center", gap: "8px", padding: "8px 6px 0 14px", height: "36px", boxSizing: "border-box" },
  title: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", pointerEvents: "none", textShadow: "0 1px 3px rgba(0, 0, 0, 0.4)" },
  close: { color: "#fff", "& .fui-Button__icon": { color: "#fff" }, ":hover": { color: "#fff", backgroundColor: "rgba(255, 255, 255, 0.15)" }, ":hover .fui-Button__icon": { color: "#fff" } },
  middle: { position: "relative", flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "2px", minHeight: 0, padding: "0 12px" },
  ringed: { borderRadius: "50%", boxShadow: "0 0 0 3px rgba(255, 255, 255, 0.9), 0 8px 28px rgba(0, 0, 0, 0.45)", animationName: { "0%": { boxShadow: "0 0 0 3px rgba(255,255,255,.9), 0 0 0 0 rgba(255,255,255,.35)" }, "70%": { boxShadow: "0 0 0 3px rgba(255,255,255,.9), 0 0 0 18px rgba(255,255,255,0)" }, "100%": { boxShadow: "0 0 0 3px rgba(255,255,255,.9), 0 0 0 0 rgba(255,255,255,0)" } }, animationDuration: "1.8s", animationIterationCount: "infinite" },
  name: { marginTop: "10px", maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textShadow: "0 1px 3px rgba(0, 0, 0, 0.4)" },
  sub: { color: "rgba(255, 255, 255, 0.85)", maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  buttons: { position: "relative", display: "flex", gap: "8px", padding: "10px 10px 10px 10px" },
  btn: { "& .fui-Button__icon": { color: "inherit" }, ":hover .fui-Button__icon": { color: "inherit" }, ":hover:active .fui-Button__icon": { color: "inherit" }, flex: 1, minWidth: 0, maxWidth: "none", width: "auto", height: "34px", borderRadius: tokens.borderRadiusMedium, boxShadow: "0 2px 8px rgba(0, 0, 0, 0.3)" },
  ok: { backgroundColor: tokens.colorBrandBackground, color: "#fff", ":hover": { backgroundColor: tokens.colorBrandBackgroundHover, color: "#fff" }, ":hover:active": { backgroundColor: tokens.colorBrandBackgroundPressed, color: "#fff" } },
  no: { backgroundColor: "#c4314b", color: "#fff", ":hover": { backgroundColor: "#a5283f", color: "#fff" }, ":hover:active": { backgroundColor: "#8f2236", color: "#fff" } },
});

export function RingWindow() {
  const s = useStyles();
  const ring = (window as { __ONDURA_RING__?: Ring }).__ONDURA_RING__;
  const photo = usePersonPhoto(ring?.email || null);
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
  const who = ring.name || tl("Unbekannt");
  const sub = [ring.video ? tl("ruft Sie per Video an") : tl("ruft Sie an"), ring.group].filter(Boolean).join(" · ");
  return (
    <div className={s.root} role="alertdialog" aria-label={tl("Eingehender Anruf")}>
      {photo ? <div className={s.backdrop} style={{ backgroundImage: `url("${photo}")` }} /> : <div className={s.plain} />}
      <div className={s.head} data-tauri-drag-region>
        {meet && <AppTile app={meet} size={16} />}
        <Text size={200} className={s.title}>
          {meet?.name ?? tl("Ondura Meet")}
        </Text>
        <Tooltip content={tl("Schließen")} relationship="label">
          <Button appearance="transparent" size="small" className={s.close} icon={<Dismiss16Regular />} onClick={dismiss} />
        </Tooltip>
      </div>
      <div className={mergeClasses("nx-in", s.middle)}>
        <PersonAvatar email={ring.email || null} name={ring.name} size={72} className={s.ringed} />
        <Text size={400} weight="semibold" className={s.name}>
          {who}
        </Text>
        <Text size={300} className={s.sub}>
          {sub}
        </Text>
      </div>
      <div className={mergeClasses("nx-in", s.buttons)} style={{ "--wait": "90ms" } as CSSProperties}>
        <Tooltip content={tl("Mit Video annehmen")} relationship="label">
          <Button appearance="transparent" className={mergeClasses(s.btn, s.ok)} icon={<Video20Filled />} onClick={() => answer(true)} />
        </Tooltip>
        <Tooltip content={tl("Annehmen")} relationship="label">
          <Button appearance="transparent" className={mergeClasses(s.btn, s.ok)} icon={<Call20Filled />} onClick={() => answer(false)} />
        </Tooltip>
        <Tooltip content={tl("Ablehnen")} relationship="label">
          <Button appearance="transparent" className={mergeClasses(s.btn, s.no)} icon={<CallEnd20Filled />} onClick={decline} />
        </Tooltip>
      </div>
    </div>
  );
}
