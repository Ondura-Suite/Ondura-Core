// The message box of Meet like Teams': formatted text (Markdown dialect of
// chatfmt.ts) with the Format bar, @ suggestions and Teams' keys
// (Ctrl+B/I/U, Ctrl+K link, Ctrl+Shift+X opens the Format bar; with the
// bar open Enter starts a new line and Ctrl+Enter sends).

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Button, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, Tooltip, makeStyles, tokens } from "@fluentui/react-components";
import {
  ArrowRedo20Regular,
  ArrowUndo20Regular,
  ChevronDown12Regular,
  Code20Regular,
  LineHorizontal120Regular,
  Link20Regular,
  TextBold20Regular,
  TextBulletListLtr20Regular,
  TextClearFormatting20Regular,
  TextHeader120Regular,
  TextHeader220Regular,
  TextHeader320Regular,
  TextItalic20Regular,
  TextNumberListLtr20Regular,
  TextParagraph20Regular,
  TextQuote20Regular,
  TextStrikethrough20Regular,
  TextUnderline20Regular,
} from "@fluentui/react-icons";
import { tl } from "../../lib/i18n";
import { PersonAvatar } from "../mail/personPhoto";
import { chatDomToMd, chatMdEditHtml } from "./chatfmt";

const useStyles = makeStyles({
  edit: {
    flex: 1,
    minHeight: "20px",
    maxHeight: "260px",
    overflowY: "auto",
    outline: "none",
    padding: "6px 8px",
    lineHeight: "20px",
    fontSize: tokens.fontSizeBase300,
    color: tokens.colorNeutralForeground1,
    overflowWrap: "anywhere",
    cursor: "text",
    "& p, & div": { margin: 0 },
    "& h1, & h2, & h3": { margin: "4px 0 2px", lineHeight: 1.3 },
    "& h1": { fontSize: "1.3em" },
    "& h2": { fontSize: "1.15em" },
    "& h3": { fontSize: "1.02em" },
    "& ul, & ol": { margin: "2px 0", paddingLeft: "22px" },
    "& blockquote": { margin: "4px 0", padding: "2px 10px", borderLeft: `3px solid ${tokens.colorNeutralStroke1}`, color: tokens.colorNeutralForeground3 },
    "& code": { fontFamily: tokens.fontFamilyMonospace, fontSize: "0.92em", padding: "1px 4px", borderRadius: "4px", backgroundColor: tokens.colorNeutralBackground3 },
    "& pre": { margin: "4px 0", padding: "8px 10px", borderRadius: "8px", backgroundColor: tokens.colorNeutralBackground3, fontFamily: tokens.fontFamilyMonospace, whiteSpace: "pre-wrap" },
    "& hr": { border: 0, borderTop: `1px solid ${tokens.colorNeutralStroke2}`, margin: "6px 0" },
    "& [data-mention]": { color: tokens.colorBrandForeground1, fontWeight: tokens.fontWeightSemibold, backgroundColor: tokens.colorBrandBackground2, borderRadius: "4px", padding: "0 3px" },
  },
  tall: { minHeight: "80px" },
  empty: { "::before": { content: "attr(data-ph)", color: tokens.colorNeutralForeground4, position: "absolute", pointerEvents: "none" } },
  bar: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "1px", padding: "2px 4px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  sep: { width: "1px", height: "20px", backgroundColor: tokens.colorNeutralStroke2, margin: "0 4px" },
  pop: {
    position: "absolute",
    left: "8px",
    bottom: "calc(100% + 6px)",
    zIndex: 30,
    minWidth: "260px",
    maxWidth: "340px",
    padding: "4px",
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow16,
  },
  popRow: { display: "flex", alignItems: "center", gap: "8px", padding: "6px 8px", borderRadius: tokens.borderRadiusMedium, cursor: "pointer", ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover } },
  popOn: { backgroundColor: tokens.colorNeutralBackground1Selected },
  popText: { display: "flex", flexDirection: "column", minWidth: 0, fontSize: tokens.fontSizeBase200, "& b": { fontSize: tokens.fontSizeBase300 }, "& small": { color: tokens.colorNeutralForeground3 } },
  allAv: { width: "24px", height: "24px", borderRadius: "50%", display: "grid", placeItems: "center", backgroundColor: tokens.colorBrandBackground2, color: tokens.colorBrandForeground1, fontWeight: 700 },
});

/** Someone the @ suggestions offer (no email: everyone in the chat). */
export interface MentionPerson {
  label: string;
  email: string;
}

export interface RichHandle {
  /** The text as Markdown. */
  get(): string;
  set(md: string): void;
  isEmpty(): boolean;
  focus(): void;
  insertText(s: string): void;
  cmd(c: string): void;
}

type Props = {
  expanded: boolean;
  /** Enter makes a new line and Ctrl+Enter sends (Meet > Settings). */
  ctrlEnter?: boolean;
  placeholder: string;
  people: () => MentionPerson[];
  onSend: () => void;
  onToggleFormat?: () => void;
  onChange?: () => void;
  onFile?: (f: File) => void;
  onEscape?: () => void;
  /** Asks for a link's address. */
  askLink: () => Promise<string | null>;
  autoFocus?: boolean;
};

export const RichComposer = forwardRef<RichHandle, Props>(function RichComposer(p, ref) {
  const s = useStyles();
  const el = useRef<HTMLDivElement>(null);
  const last = useRef<Range | null>(null);
  const [empty, setEmpty] = useState(true);
  const [pop, setPop] = useState<{ list: MentionPerson[]; pick: number } | null>(null);
  const at = useRef<{ node: Text; start: number; end: number } | null>(null);
  const props = useRef(p);
  props.current = p;

  const isEmpty = () => {
    const e = el.current;
    return !e || (!e.textContent?.trim() && !e.querySelector("[data-mention],hr,li"));
  };
  const sync = () => {
    setEmpty(isEmpty());
    props.current.onChange?.();
  };
  const keepCaret = () => {
    const sel = getSelection();
    if (sel?.rangeCount && el.current?.contains(sel.anchorNode)) last.current = sel.getRangeAt(0).cloneRange();
  };
  const restore = () => {
    el.current?.focus();
    const sel = getSelection();
    if (last.current && sel) {
      sel.removeAllRanges();
      sel.addRange(last.current);
    }
  };
  const link = async () => {
    const sel = getSelection();
    const keep = sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    const label = String(sel ?? "");
    const url = await props.current.askLink();
    if (!url || !/^(https?:\/\/|mailto:)\S+$/i.test(url.trim())) return;
    el.current?.focus();
    if (keep && sel) {
      sel.removeAllRanges();
      sel.addRange(keep);
    }
    const u = url.trim();
    if (label) document.execCommand("createLink", false, u);
    else {
      const a = document.createElement("a");
      a.href = u;
      a.textContent = u;
      document.execCommand("insertHTML", false, a.outerHTML + "&nbsp;");
    }
    sync();
  };
  const code = () => {
    const sel = getSelection();
    if (!sel?.rangeCount) return;
    const r = sel.getRangeAt(0);
    const text = String(sel);
    if (!text || text.includes("\n")) {
      document.execCommand("formatBlock", false, "pre");
      return sync();
    }
    const c = document.createElement("code");
    c.textContent = text;
    r.deleteContents();
    r.insertNode(c);
    r.setStartAfter(c);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    sync();
  };
  const cmd = (c: string) => {
    el.current?.focus();
    if (c === "code") return code();
    if (c === "link") return void link();
    if (c === "hr") document.execCommand("insertHTML", false, "<hr><div><br></div>");
    else if (["h1", "h2", "h3", "p", "blockquote", "pre"].includes(c)) document.execCommand("formatBlock", false, c === "p" ? "div" : c);
    else document.execCommand(c, false);
    sync();
  };
  useImperativeHandle(ref, () => ({
    get: () => (el.current ? chatDomToMd(el.current) : ""),
    set: (md: string) => {
      if (el.current) el.current.innerHTML = md ? chatMdEditHtml(md) : "";
      setEmpty(isEmpty());
    },
    isEmpty,
    focus: () => {
      const e = el.current;
      if (!e) return;
      e.focus();
      const r = document.createRange();
      r.selectNodeContents(e);
      r.collapse(false);
      const sel = getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
    },
    insertText: (t: string) => {
      restore();
      document.execCommand("insertText", false, t);
      sync();
    },
    cmd,
  }));
  useEffect(() => {
    if (p.autoFocus) el.current?.focus();
  }, [p.autoFocus]);

  const choose = (person: MentionPerson | undefined) => {
    const a = at.current;
    const sel = getSelection();
    if (!person || !a || !sel) return;
    const r = document.createRange();
    r.setStart(a.node, a.start);
    r.setEnd(a.node, a.end);
    r.deleteContents();
    const chip = document.createElement("span");
    chip.contentEditable = "false";
    chip.dataset.mention = person.email || "everyone";
    chip.textContent = person.label;
    r.insertNode(chip);
    const sp = document.createTextNode("\u00a0");
    chip.after(sp);
    r.setStart(sp, 1);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    at.current = null;
    setPop(null);
    sync();
  };
  const mention = () => {
    const sel = getSelection();
    const n = sel?.anchorNode;
    if (!sel || !n || n.nodeType !== 3 || !el.current?.contains(n)) return setPop(null);
    const before = (n.nodeValue ?? "").slice(0, sel.anchorOffset);
    const m = /(^|[\s(\u00a0])@([^\s@]{0,30})$/.exec(before);
    if (!m) {
      at.current = null;
      return setPop(null);
    }
    at.current = { node: n as Text, start: sel.anchorOffset - m[2].length - 1, end: sel.anchorOffset };
    const q = m[2].toLowerCase();
    const list = props.current
      .people()
      .filter((x) => !q || x.label.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)) || x.email.toLowerCase().startsWith(q) || x.label.toLowerCase().startsWith(q))
      .slice(0, 8);
    setPop(list.length ? { list, pick: 0 } : null);
  };

  return (
    <div style={{ position: "relative", display: "flex", flex: 1, minWidth: 0 }}>
      {pop && (
        <div className={s.pop} data-surface="menu" role="listbox" aria-label={tl("Personen erwähnen")}>
          {pop.list.map((x, i) => (
            <div
              key={x.email || "everyone"}
              role="option"
              aria-selected={i === pop.pick}
              className={`${s.popRow} ${i === pop.pick ? s.popOn : ""}`}
              onMouseDown={(e) => (e.preventDefault(), choose(x))}
            >
              {x.email ? <PersonAvatar email={x.email} name={x.label} size={24} /> : <span className={s.allAv}>@</span>}
              <span className={s.popText}>
                <b>{x.label}</b>
                <small>{x.email || tl("Alle in diesem Chat benachrichtigen")}</small>
              </span>
            </div>
          ))}
        </div>
      )}
      <div
        ref={el}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label={p.placeholder}
        data-ph={p.placeholder}
        spellCheck
        className={`${s.edit} ${p.expanded ? s.tall : ""} ${empty ? s.empty : ""}`}
        onKeyUp={keepCaret}
        onMouseUp={keepCaret}
        onFocus={keepCaret}
        onBlur={() => setTimeout(() => setPop(null), 150)}
        onInput={() => (keepCaret(), sync(), mention())}
        onKeyDown={(e) => {
          if (pop) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const n = pop.list.length;
              setPop({ ...pop, pick: (pop.pick + (e.key === "ArrowDown" ? 1 : -1) + n) % n });
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              choose(pop.list[pop.pick]);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setPop(null);
              return;
            }
          }
          const k = e.key.toLowerCase();
          const mod = e.ctrlKey || e.metaKey;
          if (mod && !e.shiftKey && k === "k") return void (e.preventDefault(), link());
          if (mod && e.shiftKey && k === "x") return void (e.preventDefault(), p.onToggleFormat?.());
          if (mod && !e.shiftKey && (k === "b" || k === "i" || k === "u")) return void (e.preventDefault(), cmd(k === "b" ? "bold" : k === "i" ? "italic" : "underline"));
          if (e.key === "Escape") return p.onEscape?.();
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            const n = getSelection()?.anchorNode;
            const x = n && (n.nodeType === 1 ? (n as Element) : n.parentElement);
            const inBlock = !!x?.closest("li,pre");
            if (mod || (!e.shiftKey && !p.expanded && !p.ctrlEnter && !inBlock)) {
              e.preventDefault();
              p.onSend();
            }
          }
        }}
        onPaste={(e) => {
          const f = [...e.clipboardData.files][0];
          if (f && p.onFile) {
            e.preventDefault();
            return p.onFile(f);
          }
          e.preventDefault();
          const html = e.clipboardData.getData("text/html");
          if (html) {
            // Parsed into a document of its own: pasted markup neither runs nor loads anything.
            const tmp = new DOMParser().parseFromString(html, "text/html").body;
            tmp.querySelectorAll("script,style").forEach((x) => x.remove());
            document.execCommand("insertHTML", false, chatMdEditHtml(chatDomToMd(tmp)));
          } else document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
          sync();
        }}
      />
    </div>
  );
});

/** The Format bar above the message box (Teams: "Format"). */
export function FormatBar({ editor }: { editor: React.RefObject<RichHandle | null> }) {
  const s = useStyles();
  const b = (c: string, icon: React.ReactElement, label: string, key?: string) => (
    <Tooltip content={key ? `${label} (${key})` : label} relationship="label">
      <Button size="small" appearance="subtle" icon={icon} onMouseDown={(e) => e.preventDefault()} onClick={() => editor.current?.cmd(c)} />
    </Tooltip>
  );
  return (
    <div className={s.bar} data-surface="bar" role="toolbar" aria-label={tl("Formatieren")}>
      {b("bold", <TextBold20Regular />, tl("Fett"), tl("Strg+B"))}
      {b("italic", <TextItalic20Regular />, tl("Kursiv"), tl("Strg+I"))}
      {b("underline", <TextUnderline20Regular />, tl("Unterstrichen"), tl("Strg+U"))}
      {b("strikeThrough", <TextStrikethrough20Regular />, tl("Durchgestrichen"))}
      <span className={s.sep} />
      <Menu>
        <MenuTrigger disableButtonEnhancement>
          <Tooltip content={tl("Absatzformat")} relationship="label">
            <Button size="small" appearance="subtle" icon={<TextHeader120Regular />} onMouseDown={(e) => e.preventDefault()}>
              <ChevronDown12Regular />
            </Button>
          </Tooltip>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            <MenuItem icon={<TextParagraph20Regular />} onClick={() => editor.current?.cmd("p")}>
              {tl("Absatz")}
            </MenuItem>
            <MenuItem icon={<TextHeader120Regular />} onClick={() => editor.current?.cmd("h1")}>
              {tl("Überschrift 1")}
            </MenuItem>
            <MenuItem icon={<TextHeader220Regular />} onClick={() => editor.current?.cmd("h2")}>
              {tl("Überschrift 2")}
            </MenuItem>
            <MenuItem icon={<TextHeader320Regular />} onClick={() => editor.current?.cmd("h3")}>
              {tl("Überschrift 3")}
            </MenuItem>
            <MenuItem icon={<Code20Regular />} onClick={() => editor.current?.cmd("pre")}>
              {tl("Codeblock")}
            </MenuItem>
          </MenuList>
        </MenuPopover>
      </Menu>
      <span className={s.sep} />
      {b("insertUnorderedList", <TextBulletListLtr20Regular />, tl("Aufzählung"))}
      {b("insertOrderedList", <TextNumberListLtr20Regular />, tl("Nummerierung"))}
      {b("blockquote", <TextQuote20Regular />, tl("Zitat"))}
      <span className={s.sep} />
      {b("link", <Link20Regular />, tl("Link einfügen"), tl("Strg+K"))}
      {b("code", <Code20Regular />, tl("Codeausschnitt"))}
      {b("hr", <LineHorizontal120Regular />, tl("Horizontale Linie"))}
      <span className={s.sep} />
      {b("removeFormat", <TextClearFormatting20Regular />, tl("Formatierung löschen"))}
      {b("undo", <ArrowUndo20Regular />, tl("Rückgängig"), tl("Strg+Z"))}
      {b("redo", <ArrowRedo20Regular />, tl("Wiederholen"), tl("Strg+Y"))}
    </div>
  );
}
