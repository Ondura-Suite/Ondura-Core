// Meetings like Teams in the call window: the people panel with roles, the
// menu of a person, meeting info and options, video effects and the
// attendance list. The options, roles and the spotlight travel between the
// people of the call (call.ts), like in the web app.

import { useState, type CSSProperties, type ReactElement, type ReactNode } from "react";
import {
  Avatar,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Field,
  Input,
  Menu,
  MenuDivider,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Option,
  Text,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowUpload20Regular,
  Copy20Regular,
  Dismiss20Regular,
  HandRight20Regular,
  MicOff16Regular,
  MicOff20Regular,
  Mic16Regular,
  MoreHorizontal16Regular,
  PersonAdd20Regular,
  PersonDelete20Regular,
  PersonStar20Regular,
  Person20Regular,
  Pin20Regular,
  PinOff20Regular,
  Prohibited20Regular,
  Video16Regular,
  VideoOff16Regular,
} from "@fluentui/react-icons";
import { CALL_BACKGROUNDS, OWN_BG_KEY, type CallOpts, type CallRole, type CallSession } from "./call";
import type { MeetApi } from "./api";
import { PersonAvatar } from "../mail/personPhoto";
import { LOCALE, tl } from "../../lib/i18n";
import { saveFile } from "../../lib/files";
import { askConfirm } from "./confirm";

const useStyles = makeStyles({
  panel: { display: "flex", flexDirection: "column", minHeight: 0, flex: 1 },
  tools: { display: "flex", gap: "6px", padding: "0 12px 10px", flexWrap: "wrap", "& > button": { flex: "1 1 auto" } },
  sec: { padding: "8px 12px 4px", fontSize: tokens.fontSizeBase200, fontWeight: tokens.fontWeightSemibold, color: "#b8b8c8" },
  row: { display: "flex", alignItems: "center", gap: "8px", padding: "5px 12px", borderRadius: "8px", "&:hover .more, & .more:focus-visible": { opacity: 1 }, ":hover": { backgroundColor: "rgba(255,255,255,0.06)" } },
  who: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column" },
  role: { fontSize: tokens.fontSizeBase100, color: "#a8a8b8" },
  ico: { color: "#b8b8c8", flexShrink: 0 },
  off: { color: "#ff6b6b" },
  more: { opacity: 0, color: "#fff", minWidth: "28px" },
  list: { flex: 1, overflowY: "auto" },
  bgs: { display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "8px" },
  bg: { height: "64px", borderRadius: "8px", border: `2px solid ${tokens.colorNeutralStroke2}`, cursor: "pointer", backgroundColor: tokens.colorNeutralBackground3, backgroundSize: "cover", backgroundPosition: "center", display: "flex", alignItems: "center", justifyContent: "center", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground2, padding: 0, fontFamily: "inherit" },
  bgOn: { border: `2px solid ${tokens.colorBrandStroke1}` },
  h3: { margin: "8px 0 2px", fontSize: tokens.fontSizeBase300, fontWeight: tokens.fontWeightSemibold },
});

export const roleName = (r: CallRole) => (r === "organizer" ? tl("Organisator") : r === "attendee" ? tl("Teilnehmer") : tl("Referent"));

/** The "…" of a person (tile or people panel): mute, pin, spotlight, role, remove. */
export function PersonMenu({ call, uid, pinned, onPin, meet, onProfile, children }: { call: CallSession; uid: number; pinned: boolean; onPin: () => void; meet?: MeetApi; onProfile?: (email: string) => void; children: ReactElement }) {
  const me = uid === call.me;
  const st = me ? call.myState : call.states[uid];
  const manage = call.canManage;
  const org = call.role(call.me) === "organizer";
  const email = call.emails[uid];
  const remove = async () => {
    if (!meet) return;
    if (!(await askConfirm(tl("Aus Besprechung entfernen"), tl("{0} aus der Besprechung entfernen?", call.names[uid] ?? ""), tl("Entfernen")))) return;
    await meet.removeFromCall(call.id, uid).catch((e) => call.notice?.(String((e as Error).message ?? e), true));
  };
  return (
    <Menu positioning="below-end">
      <MenuTrigger disableButtonEnhancement>{children}</MenuTrigger>
      <MenuPopover>
        <MenuList>
          {!me && manage && st?.mic !== false && (
            <MenuItem icon={<MicOff20Regular />} onClick={() => call.muteOne(uid)}>
              {tl("Teilnehmer stummschalten")}
            </MenuItem>
          )}
          {!me && manage && st?.hand && (
            <MenuItem icon={<HandRight20Regular />} onClick={() => call.lowerHandOf(uid)}>
              {tl("Hand senken")}
            </MenuItem>
          )}
          {!me && (
            <MenuItem icon={pinned ? <PinOff20Regular /> : <Pin20Regular />} onClick={onPin}>
              {pinned ? tl("Lösen") : tl("Für mich anheften")}
            </MenuItem>
          )}
          {manage && (
            <MenuItem icon={<PersonStar20Regular />} onClick={() => call.setSpot(call.spot === uid ? null : uid)}>
              {call.spot === uid ? tl("Hervorhebung beenden") : tl("Für alle hervorheben")}
            </MenuItem>
          )}
          {org && !me && (
            <>
              <MenuDivider />
              <MenuItem icon={<Person20Regular />} onClick={() => call.setRole(uid, call.role(uid) === "attendee" ? "presenter" : "attendee")}>
                {call.role(uid) === "attendee" ? tl("Zum Referenten machen") : tl("Zum Teilnehmer machen")}
              </MenuItem>
              {meet && (
                <MenuItem icon={<PersonDelete20Regular />} onClick={() => void remove()}>
                  {tl("Aus Besprechung entfernen")}
                </MenuItem>
              )}
            </>
          )}
          {!me && email && onProfile && (
            <>
              <MenuDivider />
              <MenuItem icon={<Person20Regular />} onClick={() => onProfile(email)}>
                {tl("Profil anzeigen")}
              </MenuItem>
            </>
          )}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

/** Teams' "Participants": who is waiting, who is in, with roles. */
export function PeoplePanel({ call, myName, meet, pinned, onPin, onAdd, onAdmit, onProfile }: { call: CallSession; myName: string; meet?: MeetApi; pinned: number | null; onPin: (id: number) => void; onAdd?: () => void; onAdmit: (guest: number, admit: boolean) => void; onProfile?: (email: string) => void }) {
  const s = useStyles();
  const lobby = Object.entries(call.lobby);
  const ids = [call.me, ...call.peerList.map((p) => p.id)];
  const manage = call.canManage;
  return (
    <div className={s.panel}>
      {(onAdd || manage) && (
        <div className={s.tools}>
          {onAdd && (
            <Button size="small" icon={<PersonAdd20Regular />} onClick={onAdd}>
              {tl("Personen hinzufügen")}
            </Button>
          )}
          {manage && ids.length > 1 && (
            <Tooltip content={tl("Alle außer Ihnen stummschalten")} relationship="description">
              <Button size="small" icon={<MicOff20Regular />} onClick={() => (call.muteAll(), call.notice?.(tl("Alle sind stummgeschaltet.")))}>
                {tl("Alle stummschalten")}
              </Button>
            </Tooltip>
          )}
        </div>
      )}
      <div className={s.list}>
        {lobby.length > 0 && (
          <>
            <div className={s.sec}>
              {tl("Im Wartebereich")} ({lobby.length})
            </div>
            {lobby.map(([id, name]) => (
              <div key={`l${id}`} className={s.row}>
                <Avatar name={name} size={28} color="colorful" />
                <Text className={s.who} truncate wrap={false} style={{ color: "#fff" }}>
                  {name}
                </Text>
                <Button size="small" appearance="primary" onClick={() => onAdmit(+id, true)}>
                  {tl("Zulassen")}
                </Button>
                <Button size="small" onClick={() => onAdmit(+id, false)}>
                  {tl("Ablehnen")}
                </Button>
              </div>
            ))}
          </>
        )}
        <div className={s.sec}>
          {tl("In dieser Besprechung")} ({ids.length})
        </div>
        {ids.map((id) => {
          const me = id === call.me;
          const st = me ? call.myState : call.states[id];
          const name = me ? `${myName} (${tl("Sie")})` : (call.names[id] ?? "");
          return (
            <div key={id} className={s.row}>
              <PersonAvatar email={call.emails[id] ?? null} name={me ? myName : name} size={32} />
              <span className={s.who}>
                <Text truncate wrap={false} style={{ color: "#fff" }}>
                  {st?.hand ? "✋ " : ""}
                  {name}
                </Text>
                <span className={s.role}>{roleName(call.role(id))}</span>
              </span>
              {st?.cam || st?.screen ? <Video16Regular className={s.ico} /> : <VideoOff16Regular className={s.ico} />}
              {st?.mic === false ? <MicOff16Regular className={mergeClasses(s.ico, s.off)} /> : <Mic16Regular className={s.ico} />}
              <PersonMenu call={call} uid={id} pinned={pinned === id} onPin={() => onPin(id)} meet={me ? undefined : meet} onProfile={onProfile}>
                <Button className={mergeClasses(s.more, "more")} size="small" appearance="transparent" icon={<MoreHorizontal16Regular />} aria-label={tl("Weitere Optionen")} />
              </PersonMenu>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Title, organizer, link and ID of the meeting. */
export function InfoDialog({ call, meetingUrl, myName, onClose }: { call: CallSession; meetingUrl: string | null; myName: string; onClose: () => void }) {
  const org = call.organizer === call.me ? myName : (call.names[call.organizer] ?? "");
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 520 }}>
        <DialogBody>
          <DialogTitle action={<Button appearance="subtle" icon={<Dismiss20Regular />} onClick={onClose} aria-label={tl("Schließen")} />}>{tl("Besprechungsinformationen")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Text weight="semibold" size={400}>
              {call.title}
            </Text>
            {org && <Text>{`${tl("Organisator")}: ${org}`}</Text>}
            {meetingUrl ? (
              <>
                <Field label={tl("Teilnahmelink")}>
                  <div style={{ display: "flex", gap: 6 }}>
                    <Input readOnly value={meetingUrl} style={{ flex: 1 }} />
                    <Button icon={<Copy20Regular />} onClick={() => void navigator.clipboard.writeText(meetingUrl).then(() => call.notice?.(tl("Link kopiert")))}>
                      {tl("Kopieren")}
                    </Button>
                  </div>
                </Field>
                <Text size={200}>{`${tl("Besprechungs-ID")}: ${call.room}`}</Text>
              </>
            ) : (
              <Text>{tl("Dieser Anruf hat keinen Teilnahmelink. Laden Sie Personen über „Personen“ ein.")}</Text>
            )}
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

/** Teams' "Meeting options" for the running meeting (only the organizer saves). */
export function OptionsDialog({ call, onClose }: { call: CallSession; onClose: () => void }) {
  const s = useStyles();
  const [o, setO] = useState<CallOpts>({ ...call.opts });
  const set = (k: keyof CallOpts, v: boolean) => setO((x) => ({ ...x, [k]: v }));
  const pres = o.presenters === "organizer" ? "organizer" : "all";
  const names = { all: tl("Alle"), organizer: tl("Nur ich und von mir gewählte Personen") };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 520 }}>
        <DialogBody>
          <DialogTitle>{tl("Besprechungsoptionen")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <h3 className={s.h3}>{tl("Wer kann präsentieren?")}</h3>
            <Dropdown value={names[pres]} selectedOptions={[pres]} onOptionSelect={(_, d) => setO((x) => ({ ...x, presenters: d.optionValue as "all" | "organizer" }))}>
              <Option value="all">{names.all}</Option>
              <Option value="organizer">{names.organizer}</Option>
            </Dropdown>
            <h3 className={s.h3}>{tl("Für Teilnehmer")}</h3>
            <Checkbox checked={o.mic !== false} onChange={(_, d) => set("mic", !!d.checked)} label={tl("Mikrofon für Teilnehmer zulassen")} />
            <Checkbox checked={o.cam !== false} onChange={(_, d) => set("cam", !!d.checked)} label={tl("Kamera für Teilnehmer zulassen")} />
            <h3 className={s.h3}>{tl("Interaktion in der Besprechung")}</h3>
            <Checkbox checked={o.reactions !== false} onChange={(_, d) => set("reactions", !!d.checked)} label={tl("Reaktionen zulassen")} />
            <Checkbox checked={o.chat !== false} onChange={(_, d) => set("chat", !!d.checked)} label={tl("Besprechungschat zulassen")} />
            <Text size={200} style={{ marginTop: 8 }}>
              {tl("Die Optionen gelten für diese Besprechung, solange sie läuft.")}
            </Text>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>{tl("Abbrechen")}</Button>
            <Button appearance="primary" onClick={() => (call.saveOpts(o), call.notice?.(tl("Besprechungsoptionen gespeichert")), onClose())}>
              {tl("Speichern")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

const BG_NAMES: Record<string, () => string> = {
  dawn: () => tl("Morgenrot"),
  sea: () => tl("Meer"),
  forest: () => tl("Wald"),
  dusk: () => tl("Abend"),
  office: () => tl("Büro"),
  night: () => tl("Nacht"),
};

/** Teams' "Video effects": no effect, blur, a picture behind oneself (also one's own). */
export function EffectsDialog({ call, onClose, onError }: { call: CallSession; onClose: () => void; onError: (e: unknown) => void }) {
  const s = useStyles();
  const [effect, setEffect] = useState(call.effect);
  const [own, setOwn] = useState(() => {
    try {
      return localStorage.getItem(OWN_BG_KEY);
    } catch {
      return null;
    }
  });
  const pick = (e: string) => {
    setEffect(e);
    call.setEffect(e).catch((x) => (setEffect(call.effect), onError(x)));
  };
  const upload = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return;
      const img = new Image();
      img.onload = () => {
        // Kept small: it lives in the window's storage.
        const k = Math.min(1, 1280 / img.naturalWidth, 720 / img.naturalHeight);
        const c = document.createElement("canvas");
        c.width = Math.round(img.naturalWidth * k);
        c.height = Math.round(img.naturalHeight * k);
        c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
        const url = c.toDataURL("image/jpeg", 0.8);
        try {
          localStorage.setItem(OWN_BG_KEY, url);
        } catch {
          return onError(tl("Das Bild ist zu groß."));
        }
        setOwn(url);
        pick("own");
        URL.revokeObjectURL(img.src);
      };
      img.src = URL.createObjectURL(f);
    };
    input.click();
  };
  const tile = (key: string, label: string, style?: CSSProperties, content?: ReactNode) => (
    <Tooltip key={key} content={label} relationship="label">
      <button type="button" className={mergeClasses(s.bg, effect === key && s.bgOn)} style={style} onClick={() => pick(key)} aria-pressed={effect === key}>
        {content}
      </button>
    </Tooltip>
  );
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 560 }}>
        <DialogBody>
          <DialogTitle>{tl("Videoeffekte")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Text>{tl("Wählen Sie einen Hintergrund. Die Vorschau sehen nur Sie.")}</Text>
            {!call.cam && <Text style={{ color: tokens.colorPaletteMarigoldForeground1 }}>{tl("Schalten Sie die Kamera ein, damit der Hintergrund zu sehen ist.")}</Text>}
            <div className={s.bgs}>
              {tile("none", tl("Keiner"), undefined, <Prohibited20Regular />)}
              {tile("blur", tl("Hintergrund weichzeichnen"), undefined, tl("Weichzeichnen"))}
              {CALL_BACKGROUNDS.map(([k, [a, b]]) => tile(k, BG_NAMES[k](), { backgroundImage: `linear-gradient(135deg, ${a}, ${b})` }))}
              {own && tile("own", tl("Mein Bild"), { backgroundImage: `url("${own}")` })}
              <Tooltip content={tl("Neues Bild hinzufügen")} relationship="label">
                <button type="button" className={s.bg} onClick={upload}>
                  <ArrowUpload20Regular />
                </button>
              </Tooltip>
            </div>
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

/** Teams' attendance report as a CSV file (Excel opens it). */
export async function saveAttendance(call: CallSession, meet: MeetApi, myName: string) {
  const r = await meet.attendance(call.id);
  const when = (t: number) => (t ? new Date(t * 1000).toLocaleString(LOCALE) : "");
  const mins = (a: { joined: number; left: number }) => Math.max(0, Math.round(((a.left || Date.now() / 1000) - a.joined) / 60));
  const rows = [[tl("Name"), tl("E-Mail"), tl("Rolle"), tl("Beigetreten"), tl("Verlassen"), tl("Minuten")]].concat(
    r.attendance.map((a) => [a.id === call.me ? myName : a.name, a.email, roleName(call.role(a.id)), when(a.joined), a.left ? when(a.left) : tl("noch in der Besprechung"), String(mins(a))]),
  );
  const csv = "\ufeff" + rows.map((x) => x.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";")).join("\r\n");
  const name = `${tl("Teilnehmerliste")} ${call.title}`.replace(/[\\/:*?"<>|]/g, " ").trim();
  await saveFile(null, name, { name: tl("CSV-Datei"), extensions: ["csv"] }, csv, "text/csv");
}
