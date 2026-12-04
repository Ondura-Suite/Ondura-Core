import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Avatar, Input, Portal, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { pim } from "../../lib/pim";
import { api } from "../../lib/api";
import { PersonAvatar } from "./personPhoto";
import { tl } from "../../lib/i18n";

const useStyles = makeStyles({
  wrap: { position: "relative", flex: 1, minWidth: 0, display: "flex" },
  // Fixed, so that a dialog's scrolling content doesn't cut it off.
  list: {
    position: "fixed",
    zIndex: 1000000,
    minWidth: "320px",
    maxHeight: "320px",
    overflowY: "auto",
    padding: "4px",
    backgroundColor: tokens.colorNeutralBackground1,
    borderRadius: tokens.borderRadiusMedium,
    boxShadow: tokens.shadow16,
  },
  item: { display: "flex", alignItems: "center", gap: "10px", padding: "6px 8px", borderRadius: tokens.borderRadiusSmall, cursor: "pointer" },
  active: { backgroundColor: tokens.colorNeutralBackground1Hover },
  text: { display: "flex", flexDirection: "column", minWidth: 0 },
  mail: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3 },
});

export interface Suggestion {
  name: string;
  email: string;
  /** Job title / department from the directory. */
  detail?: string;
  isGroup?: boolean;
  /** A contact group of the Ondura Server: picking it adds its people. */
  members?: { name: string; email: string }[];
}

type OnduraGroup = { id: number; name: string; members: { name: string; email: string }[] };
let groupCache: { at: number; groups: OnduraGroup[] } | null = null;

/** Contact groups changed: the next suggestions load them again. */
export function forgetOnduraGroups() {
  groupCache = null;
}

/** Contact groups of the signed-in Ondura accounts (kept for five minutes). */
async function onduraGroups(): Promise<OnduraGroup[]> {
  if (groupCache && Date.now() - groupCache.at < 300_000) return groupCache.groups;
  const { onduraAccounts, onduraApi } = await import("../../lib/ondura");
  const groups: OnduraGroup[] = [];
  for (const a of (await onduraAccounts()).filter((x) => x.mail)) {
    const r = await onduraApi<{ groups: OnduraGroup[] }>(a.key, "GET", "/contact-groups").catch(() => null);
    if (r) groups.push(...r.groups.filter((g) => g.members.length));
  }
  groupCache = { at: Date.now(), groups };
  return groups;
}

/** People of the directories of all signed-in Ondura accounts. */
async function onduraPeople(query: string, limit: number): Promise<Suggestion[]> {
  const { onduraAccounts } = await import("../../lib/ondura");
  const { suggestOnduraPeople } = await import("../../lib/onduraPeople");
  const lists = await Promise.all((await onduraAccounts().catch(() => [])).map((a) => suggestOnduraPeople(a.key, query, limit).catch(() => [])));
  return lists.flat();
}

/** Shared mailboxes of the signed-in Ondura Servers, then the directories
 * (for opening a shared mailbox). */
export async function suggestMailboxes(query: string): Promise<Suggestion[]> {
  const { onduraAccounts } = await import("../../lib/ondura");
  const { onduraDirectory, matchRank } = await import("../../lib/onduraPeople");
  const out: Suggestion[] = [];
  for (const a of await onduraAccounts().catch(() => [])) {
    for (const p of await onduraDirectory(a.key)) {
      if (p.kind === "shared" && matchRank(p, query) !== null) out.push({ name: p.name || p.email, email: p.email, detail: tl("Freigegebenes Postfach") });
    }
  }
  const seen = new Set(out.map((x) => x.email.toLowerCase()));
  for (const p of await suggestPeople(query, 10)) if (!p.members && !seen.has(p.email.toLowerCase())) out.push(p);
  return out.slice(0, 10);
}

/** Address book contacts first, then the directories (the people of the
 * Ondura Servers signed in, global address lists) and frequent
 * correspondents, without duplicates. */
export async function suggestPeople(query: string, limit = 10): Promise<Suggestion[]> {
  const [contacts, ondura, people, groups] = await Promise.all([
    pim.suggest(query).catch(() => []),
    onduraPeople(query, limit),
    api.searchPeople(query, limit).catch(() => []),
    onduraGroups().catch(() => []),
  ]);
  const out: Suggestion[] = [];
  const seen = new Set<string>();
  const q = query.toLowerCase();
  for (const g of groups.filter((x) => x.name.toLowerCase().includes(q)).slice(0, 3)) {
    out.push({ name: g.name, email: `group:${g.id}`, detail: g.members.length === 1 ? tl("Kontaktgruppe · 1 Person") : tl("Kontaktgruppe · {0} Personen", g.members.length), isGroup: true, members: g.members });
  }
  for (const c of contacts) {
    if (seen.has(c.email.toLowerCase())) continue;
    seen.add(c.email.toLowerCase());
    out.push({ name: c.name, email: c.email });
  }
  for (const p of ondura) {
    if (seen.has(p.email.toLowerCase())) continue;
    seen.add(p.email.toLowerCase());
    out.push(p);
  }
  for (const p of people) {
    if (seen.has(p.email.toLowerCase())) continue;
    seen.add(p.email.toLowerCase());
    const detail = p.isGroup ? tl("Gruppe") : [p.jobTitle, p.department, p.office].filter(Boolean).join(" · ");
    out.push({ name: p.name, email: p.email, detail: detail || undefined, isGroup: p.isGroup });
  }
  return out.slice(0, limit);
}

/** Comma-separated address field with suggestions from the address books. */
export function RecipientInput({
  value,
  onChange,
  className,
  autoFocus,
  appearance = "underline",
  placeholder,
  suggest = suggestPeople,
  minChars = 1,
  single = false,
  type,
  style,
  onEnter,
}: {
  value: string;
  onChange: (v: string) => void;
  className?: string;
  autoFocus?: boolean;
  appearance?: "underline" | "outline";
  placeholder?: string;
  /** Where suggestions come from (default: address books and directories). */
  suggest?: (query: string) => Promise<Suggestion[]>;
  /** Letters typed before suggestions show. */
  minChars?: number;
  /** One address only: picking a person puts just their address in. */
  single?: boolean;
  type?: "email" | "text";
  /** Style of the field's box (e.g. its width in a row). */
  style?: CSSProperties;
  /** Enter with no suggestion open. */
  onEnter?: () => void;
}) {
  const s = useStyles();
  const [items, setItems] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(0);
  const seq = useRef(0);
  const wrap = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number; width: number } | null>(null);
  useEffect(() => {
    if (!items.length) return;
    const place = () => {
      const r = wrap.current?.getBoundingClientRect();
      if (r) setAt({ left: r.left, top: r.bottom + 2, width: r.width });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => (window.removeEventListener("resize", place), window.removeEventListener("scroll", place, true));
  }, [items.length]);

  const token = single ? value.trim() : value.split(/[,;]/).pop()!.trim();
  // Only what the user types gets suggestions, not a value given in advance.
  const [typed, setTyped] = useState(false);

  useEffect(() => {
    if (!typed || token.length < minChars || token.includes(">")) {
      setItems([]);
      return;
    }
    const n = ++seq.current;
    const t = setTimeout(() => {
      suggest(token).then(
        (r) => n === seq.current && (setItems(r), setActive(0)),
        () => setItems([]),
      );
    }, 120);
    return () => clearTimeout(t);
  }, [token, suggest, minChars, typed]);

  const pick = (sug: Suggestion) => {
    if (single) {
      onChange(sug.members?.[0]?.email ?? sug.email);
      setItems([]);
      return;
    }
    const parts = value.split(/[,;]/);
    parts.pop();
    const head = parts.map((p) => p.trim()).filter(Boolean);
    const one = (n: string, email: string) => {
      const name = n.replace(/[,;<>"]/g, " ").trim();
      return name && name !== email ? `${name} <${email}>` : email;
    };
    const addrs = sug.members ? sug.members.map((m) => one(m.name, m.email)) : [one(sug.name, sug.email)];
    onChange([...head, ...addrs].join(", ") + ", ");
    setItems([]);
  };

  return (
    <div className={s.wrap} ref={wrap} style={style}>
      <Input
        appearance={appearance}
        placeholder={placeholder}
        className={className}
        style={{ flex: 1 }}
        value={value}
        type={type}
        autoFocus={autoFocus}
        onChange={(_, d) => (setTyped(true), onChange(d.value))}
        onBlur={() => setTimeout(() => setItems([]), 150)}
        onKeyDown={(e) => {
          if (!items.length) {
            if (e.key === "Enter" && onEnter) (e.preventDefault(), onEnter());
            return;
          }
          if (e.key === "ArrowDown") (e.preventDefault(), setActive((a) => (a + 1) % items.length));
          else if (e.key === "ArrowUp") (e.preventDefault(), setActive((a) => (a - 1 + items.length) % items.length));
          else if (e.key === "Enter" || e.key === "Tab") (e.preventDefault(), pick(items[active]));
          else if (e.key === "Escape") setItems([]);
        }}
      />
      {items.length > 0 && (
        <Portal>
        <div className={s.list} role="listbox" style={at ? { left: at.left, top: at.top, width: Math.max(at.width, 320) } : { visibility: "hidden" }}>
          {items.map((it, i) => (
            <div
              key={it.email}
              role="option"
              aria-selected={i === active}
              className={mergeClasses(s.item, i === active && s.active)}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => (e.preventDefault(), pick(it))}
            >
              {it.members || it.isGroup ? <Avatar name={it.name} size={28} color="colorful" /> : <PersonAvatar email={it.email} name={it.name} size={28} />}
              <span className={s.text}>
                <span>{it.name}</span>
                {!it.members && <span className={s.mail}>{it.email}</span>}
                {it.detail && <span className={s.mail}>{it.detail}</span>}
              </span>
            </div>
          ))}
        </div>
        </Portal>
      )}
    </div>
  );
}
