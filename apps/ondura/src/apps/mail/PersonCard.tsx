// A name in a message header that opens the person's card: picture, title,
// department, office, phone and manager from the directories (Microsoft 365,
// the Ondura Server), with "send e-mail" and "copy address".

import { useEffect, useState } from "react";
import { Button, Popover, PopoverSurface, PopoverTrigger, Text, makeStyles, tokens } from "@fluentui/react-components";
import { Call16Regular, Copy16Regular, Mail16Regular, Organization16Regular, Location16Regular } from "@fluentui/react-icons";
import { api } from "../../lib/api";
import { onduraAccounts } from "../../lib/ondura";
import { onduraDirectory } from "../../lib/onduraPeople";
import { tl } from "../../lib/i18n";
import { PersonAvatar } from "./personPhoto";

const useStyles = makeStyles({
  name: {
    background: "none",
    border: "none",
    padding: 0,
    font: "inherit",
    color: "inherit",
    cursor: "pointer",
    textAlign: "left",
    ":hover": { color: tokens.colorBrandForeground1, textDecorationLine: "underline" },
  },
  card: { width: "340px", padding: "16px", display: "flex", flexDirection: "column", gap: "12px" },
  head: { display: "flex", gap: "14px", alignItems: "center", minWidth: 0 },
  text: { display: "flex", flexDirection: "column", minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  rows: { display: "grid", gridTemplateColumns: "16px 1fr", gap: "6px 10px", alignItems: "center", paddingTop: "10px", borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
  ellipsis: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  actions: { display: "flex", gap: "8px", flexWrap: "wrap" },
});

interface Details {
  title?: string;
  department?: string;
  office?: string;
  phone?: string;
  mobile?: string;
  manager?: string;
}

/** What the directories know about `email` (empty when nothing). */
async function details(email: string): Promise<Details> {
  const low = email.toLowerCase();
  const org = await api.orgInfo(email).catch(() => null);
  if (org?.person) {
    const p = org.person;
    return { title: p.jobTitle ?? undefined, department: p.department ?? undefined, office: p.office ?? undefined, phone: p.phone ?? undefined, manager: org.manager?.name };
  }
  for (const a of await onduraAccounts().catch(() => [])) {
    const dir = await onduraDirectory(a.key);
    const p = dir.find((x) => x.email.toLowerCase() === low) as (typeof dir)[number] & { phone?: string; mobile?: string; manager?: string };
    if (p) {
      const m = p.manager ? dir.find((x) => x.email.toLowerCase() === p.manager!.toLowerCase()) : undefined;
      return { title: p.title, department: p.department, office: p.office, phone: p.phone, mobile: p.mobile, manager: m?.name ?? p.manager };
    }
  }
  return {};
}

function Card({ name, email }: { name: string; email: string }) {
  const s = useStyles();
  const [d, setD] = useState<Details | null>(null);
  useEffect(() => {
    let live = true;
    details(email).then((x) => live && setD(x), () => live && setD({}));
    return () => void (live = false);
  }, [email]);
  const work = [d?.title, d?.department].filter(Boolean).join(" · ");
  const tel = (n: string) => <a href={`tel:${n.replace(/[^+\d]/g, "")}`}>{n}</a>;
  return (
    <div className={s.card}>
      <div className={s.head}>
        <PersonAvatar email={email} name={name} size={56} />
        <div className={s.text}>
          <Text weight="semibold" size={500} className={s.ellipsis}>{name}</Text>
          {work && <Text className={s.muted}>{work}</Text>}
        </div>
      </div>
      <div className={s.actions}>
        <Button appearance="primary" size="small" icon={<Mail16Regular />} onClick={() => window.dispatchEvent(new CustomEvent("ondura-mailto", { detail: `mailto:${email}` }))}>
          {tl("E-Mail senden")}
        </Button>
        <Button size="small" icon={<Copy16Regular />} onClick={() => void navigator.clipboard.writeText(name && name !== email ? `${name} <${email}>` : email)}>
          {tl("Adresse kopieren")}
        </Button>
      </div>
      <div className={s.rows}>
        <Mail16Regular />
        <span className={s.ellipsis}>{email}</span>
        {d?.phone && (
          <>
            <Call16Regular />
            <span>{tel(d.phone)}</span>
          </>
        )}
        {d?.mobile && (
          <>
            <Call16Regular />
            <span>{tel(d.mobile)}</span>
          </>
        )}
        {d?.office && (
          <>
            <Location16Regular />
            <span>{d.office}</span>
          </>
        )}
        {d?.manager && (
          <>
            <Organization16Regular />
            <span className={s.ellipsis}>{tl("Vorgesetzte(r): {0}", d.manager)}</span>
          </>
        )}
      </div>
    </div>
  );
}

/** A person's name that opens their card. */
export function PersonName({ person, className }: { person: { name?: string | null; email: string } | null | undefined; className?: string }) {
  const s = useStyles();
  if (!person?.email) return <span className={className}>{person?.name ?? ""}</span>;
  const name = person.name || person.email;
  return (
    <Popover withArrow positioning="below-start">
      <PopoverTrigger disableButtonEnhancement>
        <button type="button" className={`${s.name} ${className ?? ""}`}>
          {name}
        </button>
      </PopoverTrigger>
      <PopoverSurface style={{ padding: 0 }}>
        <Card name={name} email={person.email} />
      </PopoverSurface>
    </Popover>
  );
}

/** Names drawn at first: a mail can have thousands of recipients. */
const SHOWN = 100;

/** Several people, separated by semicolons, each opening their card. */
export function PeopleNames({ people }: { people: { name?: string | null; email: string }[] }) {
  const s = useStyles();
  const [all, setAll] = useState(false);
  const rest = all ? 0 : Math.max(0, people.length - SHOWN);
  return (
    <>
      {people.slice(0, people.length - rest).map((p, i) => (
        <span key={p.email + i}>
          {i > 0 && "; "}
          <PersonName person={p} />
        </span>
      ))}
      {rest > 0 && (
        <>
          {"; "}
          <button type="button" className={s.name} onClick={() => setAll(true)}>
            +{rest}
          </button>
        </>
      )}
    </>
  );
}
