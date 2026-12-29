// The bar at the top of the screen while one shares one's screen in a call
// (src-tauri/src/share_bar.rs), like in Teams: "You are presenting", the
// time, the microphone, back to the call, "Stop sharing" and hang up. The
// Meet window passes the state as `__ONDURA_SHARE__` and later as event
// `meet-share-state`; the buttons go back to it (`meet_share_action`).

import { useEffect, useState } from "react";
import { Button, Tooltip, makeStyles, mergeClasses } from "@fluentui/react-components";
import { CallEnd20Filled, Mic20Regular, MicOff20Regular, ReOrderDotsVertical20Regular, ShareScreenStop20Regular, WindowArrowUp20Regular } from "@fluentui/react-icons";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { tl } from "../../lib/i18n";

type Share = { title: string; mic: boolean; since: number };

const useStyles = makeStyles({
  root: {
    height: "100vh",
    boxSizing: "border-box",
    display: "flex",
    alignItems: "center",
    gap: "6px",
    padding: "0 8px 0 4px",
    backgroundColor: "#1f1f27",
    color: "#fff",
    border: "1px solid #3a3a46",
    overflow: "hidden",
    userSelect: "none",
    cursor: "default",
    fontSize: "13px",
  },
  grip: { color: "#8a8a96", display: "flex", alignItems: "center", cursor: "grab", height: "100%" },
  dot: { width: "8px", height: "8px", borderRadius: "4px", backgroundColor: "#e5484d", flexShrink: 0 },
  label: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", height: "100%", display: "flex", alignItems: "center", gap: "8px" },
  time: { color: "#b5b5c0", fontVariantNumeric: "tabular-nums" },
  btn: { minWidth: "34px", height: "34px", borderRadius: "17px", color: "#fff", backgroundColor: "#30303c", border: "none", ":hover": { backgroundColor: "#3f3f4c", color: "#fff" } },
  off: { backgroundColor: "#fff", color: "#16161d", ":hover": { backgroundColor: "#e6e6e6", color: "#16161d" } },
  stop: { height: "34px", borderRadius: "17px", color: "#fff", backgroundColor: "#c4314b", border: "none", whiteSpace: "nowrap", ":hover": { backgroundColor: "#a5283f", color: "#fff" } },
  end: { backgroundColor: "#c4314b", ":hover": { backgroundColor: "#a5283f", color: "#fff" } },
});

function duration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m % 60)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

export function ShareBar() {
  const s = useStyles();
  const [share, setShare] = useState<Share | null>((window as { __ONDURA_SHARE__?: Share }).__ONDURA_SHARE__ ?? null);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    const off = listen<Share>("meet-share-state", (e) => setShare(e.payload));
    return () => {
      clearInterval(t);
      void off.then((u) => u());
    };
  }, []);
  const act = (action: "stop" | "mic" | "show" | "leave") => () => void invoke("meet_share_action", { action }).catch(console.warn);
  if (!share) return null;
  return (
    <div className={s.root} role="toolbar" aria-label={tl("Sie präsentieren")} data-tauri-drag-region>
      <span className={s.grip} data-tauri-drag-region>
        <ReOrderDotsVertical20Regular style={{ pointerEvents: "none" }} />
      </span>
      <span className={s.dot} data-tauri-drag-region />
      <span className={mergeClasses("nx-in", s.label)} data-tauri-drag-region title={share.title}>
        {tl("Sie präsentieren")}
        <span className={s.time} data-tauri-drag-region>
          {duration(Date.now() - share.since)}
        </span>
      </span>
      <Tooltip content={share.mic ? tl("Stummschalten") : tl("Stummschaltung aufheben")} relationship="label">
        <Button className={mergeClasses(s.btn, !share.mic && s.off)} icon={share.mic ? <Mic20Regular /> : <MicOff20Regular />} onClick={act("mic")} />
      </Tooltip>
      <Tooltip content={tl("Anruf anzeigen")} relationship="label">
        <Button className={s.btn} icon={<WindowArrowUp20Regular />} onClick={act("show")} />
      </Tooltip>
      <Button className={s.stop} icon={<ShareScreenStop20Regular />} onClick={act("stop")}>
        {tl("Freigabe beenden")}
      </Button>
      <Tooltip content={tl("Auflegen")} relationship="label">
        <Button className={mergeClasses(s.btn, s.end)} icon={<CallEnd20Filled />} onClick={act("leave")} />
      </Tooltip>
    </div>
  );
}
