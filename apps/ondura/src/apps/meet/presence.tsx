// Presence in Ondura Meet: whether people are available, busy, away or
// offline (the server's `/presence`). The Meet process reports one's own
// presence in the background (src-tauri/src/meet_bg.rs) and the window
// asks for the people it shows every 30 seconds; one's own status is
// chosen here or in the tray.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Menu, MenuDivider, MenuItemCheckbox, MenuItemRadio, MenuList, MenuPopover, MenuTrigger, PresenceBadge, Text, Tooltip, type PresenceBadgeStatus } from "@fluentui/react-components";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "../../lib/api";
import { tl, tlc } from "../../lib/i18n";
import type { MeetApi } from "./api";
import { PersonAvatar } from "../mail/personPhoto";

export type Presence = "online" | "busy" | "away" | "offline";
export type Choice = "auto" | "busy" | "away" | "offline";

export interface Me {
  status: Presence | "";
  choice: Choice;
}

/** The badge Fluent draws for a status. */
export function badgeOf(status: string | undefined): PresenceBadgeStatus | undefined {
  switch (status) {
    case "online":
      return "available";
    case "busy":
      return "busy";
    case "away":
      return "away";
    case "offline":
      return "offline";
    default:
      return undefined;
  }
}

export function presenceLabel(status: string | undefined): string {
  switch (status) {
    case "online":
      return tlc("presence", "Verfügbar");
    case "busy":
      return tlc("presence", "Beschäftigt");
    case "away":
      return tlc("presence", "Abwesend");
    case "offline":
      return tlc("presence", "Offline");
    default:
      return "";
  }
}

/** Avatar `badge` prop for someone's status (none while unknown). */
export function presenceBadge(status: string | undefined) {
  const b = badgeOf(status);
  return b ? { status: b, outOfOffice: false } : undefined;
}

const POLL = 30_000;

/** The status of `ids` (and one's own), kept up to date. */
export function usePresence(api: MeetApi, ids: number[]) {
  const [people, setPeople] = useState<Record<string, Presence>>({});
  const [me, setMe] = useState<Me | null>(null);
  const [supported, setSupported] = useState(true);
  const key = useMemo(() => [...new Set(ids)].sort((a, b) => a - b).join(","), [ids]);

  const load = useCallback(async () => {
    try {
      const r = await api.presence(key ? key.split(",").map(Number) : []);
      setPeople(r.people ?? {});
      setMe(r.me);
      setSupported(true);
    } catch {
      // An older server without presence shows no dots.
      setSupported(false);
    }
  }, [api, key]);

  useEffect(() => {
    if (!supported) return;
    void load();
    const t = setInterval(() => void load(), POLL);
    return () => clearInterval(t);
  }, [load, supported]);

  // The background process reports a new own status (tray, idle, a call).
  useEffect(() => {
    if (!isTauri) return;
    const off = listen<Me>("meet-presence", (e) => {
      setMe(e.payload);
      void load();
    });
    return () => void off.then((f) => f());
  }, [load]);

  const choose = useCallback(
    async (status: Choice) => {
      const r: Me = isTauri ? await invoke<Me>("meet_set_presence", { status }) : (await api.setPresence(status)).me;
      setMe(r);
    },
    [api],
  );
  return { people, me, supported, choose };
}

/** One's own status with a menu to choose another (and, on the desktop,
 * whether Meet keeps running in the background). */
export function PresencePicker({ me, onChoose, report, account }: { me: Me | null; onChoose: (c: Choice) => Promise<void>; report: (e: unknown) => void; account?: { email: string; name: string } }) {
  const [background, setBackground] = useState<boolean | null>(null);
  useEffect(() => {
    if (isTauri) void invoke<boolean>("meet_background").then(setBackground, () => setBackground(null));
  }, []);
  const choice = me?.choice ?? "auto";
  const checked = { status: [choice], ...(background !== null ? { options: background ? ["background"] : [] } : {}) };
  const items: [Choice, Presence, string][] = [
    ["auto", "online", tlc("presence", "Verfügbar")],
    ["busy", "busy", tlc("presence", "Beschäftigt")],
    ["away", "away", tlc("presence", "Abwesend")],
    ["offline", "offline", tlc("presence", "Als offline anzeigen")],
  ];
  return (
    <Menu
      checkedValues={checked}
      onCheckedValueChange={(_, d) => {
        if (d.name === "status" && d.checkedItems[0]) void onChoose(d.checkedItems[0] as Choice).catch(report);
        if (d.name === "options") {
          const on = d.checkedItems.includes("background");
          void invoke<boolean>("meet_set_background", { on }).then(setBackground, report);
        }
      }}
    >
      <MenuTrigger disableButtonEnhancement>
        <Tooltip content={`${tl("Ihr Status")}: ${presenceLabel(me?.status || undefined)}`} relationship="label">
          {account ? (
            <Button appearance="transparent" style={{ minWidth: 0, padding: 4, borderRadius: "50%" }} aria-label={tl("Ihr Status")}>
              <PersonAvatar email={account.email} name={account.name || account.email} size={32} badge={{ status: badgeOf(me?.status || undefined) ?? "unknown" }} />
            </Button>
          ) : (
            <Button appearance="subtle" icon={<PresenceBadge size="small" status={badgeOf(me?.status || undefined) ?? "unknown"} />} />
          )}
        </Tooltip>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          <Text size={200} weight="semibold" style={{ display: "block", padding: "6px 10px 2px" }}>
            {tl("Ihr Status")}
          </Text>
          {items.map(([value, status, label]) => (
            <MenuItemRadio key={value} name="status" value={value} icon={<PresenceBadge size="small" status={badgeOf(status)!} />}>
              {label}
            </MenuItemRadio>
          ))}
          {background !== null && (
            <>
              <MenuDivider />
              <MenuItemCheckbox name="options" value="background">
                <Tooltip content={tl("Ondura Meet läuft im Hintergrund weiter, wenn das Fenster geschlossen ist.")} relationship="description">
                  <span>{tl("Im Hintergrund ausführen")}</span>
                </Tooltip>
              </MenuItemCheckbox>
            </>
          )}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}
