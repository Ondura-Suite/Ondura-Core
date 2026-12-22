// Formatted chat messages: Ondura's small Markdown dialect, the same as the
// server's web app reads and writes (crates/server/src/webmail/index.html,
// chatMd*): **bold**, *italic*, __underline__, ~~strike~~, `code`,
// [text](https://…), @[Name](address) mentions, "# " headings, "> " quotes,
// "- " and "1. " lists, ``` code blocks and "---".
/* eslint-disable */

const esc = (s: string) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The reader, whose own mentions stand out. */
export type MdReader = { email: string } | null;

const CHAT_MD_ESC = /([\\*_~`\[\]])/g;
// Marks in typed text are escaped; web addresses stay as they are.
export function chatMdEscape(s: string): string { return s.split(/(https?:\/\/[^\s<>"'`]+)/).map((p, i) => i % 2 ? p : p.replace(CHAT_MD_ESC, "\\$1")).join(""); }
// Inline marks to HTML. `me` is the reader's member entry (their mentions stand out).
function chatMdInline(s: string, me: MdReader): string {
  const mine = me ? [me.email.toLowerCase()] : [];
  let out = "", i = 0;
  // What was found last is remembered for every mark: text full of opening
  // marks is then read once, not once per mark.
  const found: Record<string, { from: number; at: number }> = {};
  const next = (mark: string, from: number, find: () => number) => { const l = found[mark]; if (l && from >= l.from && (l.at < 0 || from < l.at)) return l.at; const at = find(); found[mark] = { from, at }; return at; };
  const closing = (mark: string, from: number) => next(mark, from, () => { for (let k = from; k <= s.length - mark.length; k++) { if (s[k] === "\\") { k++; continue; } if (s.startsWith(mark, k) && k > from) return k; } return -1; });
  const target = (from: number) => { if (s[from] !== "(") return -1; const k = next("(", from, () => { for (let k = from + 1; k < s.length; k++) if (s[k] === ")" || s[k] === " ") return k; return -1; }); return s[k] === ")" ? k : -1; };
  while (i < s.length) {
    const c = s[i];
    if (c === "\\" && i + 1 < s.length) { out += esc(s[i + 1]); i += 2; continue; }
    if (c === "`") { const e = s.indexOf("`", i + 1); if (e > i + 1) { out += `<code>${esc(s.slice(i + 1, e))}</code>`; i = e + 1; continue; } }
    let hit = false;
    for (const [mark, tag] of [["**", "b"], ["__", "u"], ["~~", "s"], ["*", "i"]]) {
      if (!s.startsWith(mark, i)) continue;
      const e = closing(mark, i + mark.length);
      if (e < 0) continue;
      out += `<${tag}>${chatMdInline(s.slice(i + mark.length, e), me)}</${tag}>`; i = e + mark.length; hit = true; break;
    }
    if (hit) continue;
    if (c === "@" && s[i + 1] === "[") {
      const e = closing("]", i + 2), te = e > 0 ? target(e + 1) : -1;
      if (te > 0) {
        const name = s.slice(i + 2, e).replace(/\\(.)/g, "$1"), who = s.slice(e + 2, te).toLowerCase();
        const all = who === "everyone";
        out += `<span class="chatat${all || mine.includes(who) ? " me" : ""}"${all ? "" : ` data-person="${esc(who)}" data-pname="${esc(name)}"`}>${esc(name)}</span>`;
        i = te + 1; continue;
      }
    }
    if (c === "[") {
      const e = closing("]", i + 1), te = e > 0 ? target(e + 1) : -1;
      const url = te > 0 ? s.slice(e + 2, te) : "";
      if (te > 0 && /^(https?:\/\/|mailto:)/i.test(url)) { out += `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${chatMdInline(s.slice(i + 1, e), me)}</a>`; i = te + 1; continue; }
    }
    const m = /^https?:\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)*_~]/.exec(s.slice(i));
    if (m && (i === 0 || /[\s(]/.test(s[i - 1]))) { out += `<a href="${esc(m[0])}" target="_blank" rel="noopener noreferrer">${esc(m[0])}</a>`; i += m[0].length; continue; }
    out += esc(c); i++;
  }
  return out;
}
// Quotes in quotes end at a depth nobody writes: every level is made inside
// the one before, and a line of thousands of ">" ended the chat for everyone
// in it.
const CHAT_QUOTES = 8;
// A whole formatted message to HTML.
export function chatMdHtml(md: string, me: MdReader, depth = 1): string {
  const lines = String(md || "").split("\n");
  let out = "";
  let para: string[] = [];
  const flush = () => { if (para.length) { out += `<p>${para.map((l) => chatMdInline(l, me)).join("<br>")}</p>`; para = []; } };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^```/.test(l)) {
      flush(); const code: string[] = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) code.push(lines[i]);
      out += `<pre class="chatcode"><code>${esc(code.join("\n"))}</code></pre>`; continue;
    }
    if (l === "---") { flush(); out += "<hr>"; continue; }
    const h = /^(#{1,3}) (.*)$/.exec(l);
    if (h) { flush(); out += `<h${h[1].length + 2}>${chatMdInline(h[2], me)}</h${h[1].length + 2}>`; continue; }
    if (/^> ?/.test(l)) {
      flush(); const q: string[] = [];
      const marks = depth < CHAT_QUOTES ? /^> ?/ : /^(> ?)+/;
      for (; i < lines.length && /^> ?/.test(lines[i]); i++) q.push(lines[i].replace(marks, ""));
      i--; out += `<blockquote>${chatMdHtml(q.join("\n"), me, depth + 1)}</blockquote>`; continue;
    }
    if (/^- /.test(l) || /^\d{1,3}\. /.test(l)) {
      flush(); const ol = /^\d/.test(l);
      const items: string[] = [];
      for (; i < lines.length && (ol ? /^\d{1,3}\. /.test(lines[i]) : /^- /.test(lines[i])); i++) items.push(lines[i].replace(/^(- |\d{1,3}\. )/, ""));
      i--; out += `<${ol ? "ol" : "ul"}>${items.map((x) => `<li>${chatMdInline(x, me)}</li>`).join("")}</${ol ? "ol" : "ul"}>`; continue;
    }
    para.push(l);
  }
  flush();
  return out;
}
// The text without marks (list previews, copying, searching).
export function chatMdPlain(md: string): string {
  return chatMdHtml(md, null).replace(/<(br|\/p|\/li|\/h\d|hr|\/pre|\/blockquote)[^>]*>/g, "\n").replace(/<span class="chatat[^>]*>/g, "@").replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/\n{2,}/g, "\n").trim();
}
export function chatMsgText(m: { fmt?: boolean; body: string }): string {
  return m.fmt ? chatMdPlain(m.body) : m.body || "";
}
// The editor's HTML back to Markdown.
export function chatDomToMd(root: Node): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type N = any;
  const lines: string[] = [];
  const inline = (n: N): string => {
    let s = "";
    n.childNodes.forEach((x: N) => {
      if (x.nodeType === 3) { s += chatMdEscape(x.nodeValue.replace(/\u00a0/g, " ").replace(/\n/g, " ")); return; }
      if (x.nodeType !== 1) return;
      const tg = x.tagName;
      if (x.dataset && x.dataset.mention) { s += `@[${chatMdEscape(x.textContent.replace(/^@/, ""))}](${x.dataset.mention})`; return; }
      if (tg === "BR") { s += "\n"; return; }
      const inner = inline(x);
      if (!inner.trim()) { s += inner; return; }
      const st = x.style || {};
      const wrap = (m: string) => { const at = inner.length - inner.trimStart().length, end = inner.trimEnd().length; s += inner.slice(0, at) + m + inner.slice(at, end) + m + inner.slice(end); };
      if (tg === "B" || tg === "STRONG" || +st.fontWeight >= 600 || st.fontWeight === "bold") wrap("**");
      else if (tg === "I" || tg === "EM" || st.fontStyle === "italic") wrap("*");
      else if (tg === "U" || /underline/.test(st.textDecoration || "")) wrap("__");
      else if (tg === "S" || tg === "STRIKE" || tg === "DEL" || /line-through/.test(st.textDecoration || "")) wrap("~~");
      else if (tg === "CODE") s += "`" + x.textContent.replace(/`/g, "'") + "`";
      else if (tg === "A" && /^(https?:|mailto:)/i.test(x.getAttribute("href") || "")) s += x.textContent === x.getAttribute("href") ? x.getAttribute("href") : `[${inner}](${x.getAttribute("href").replace(/[()\s]/g, (c: string) => encodeURIComponent(c))})`;
      else s += inner;
    });
    return s;
  };
  const lineStart = (l: string) => l.replace(/^(#{1,3} |> |- |\d{1,3}\. |---$|```)/, "\\$1");
  const block = (n: N, prefix: string) => {
    let buf: string | null = null;
    const push = (text: string, raw?: boolean) => { text.split("\n").forEach((l: string) => lines.push(prefix + (raw ? l : lineStart(l)))); };
    const end = () => { if (buf !== null) { push(buf.trimEnd()); buf = null; } };
    n.childNodes.forEach((x: N) => {
      const tg = x.nodeType === 1 ? x.tagName : "";
      if (["DIV", "P", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "BLOCKQUOTE", "PRE", "HR", "TABLE"].includes(tg)) {
        end();
        if (/^H[1-6]$/.test(tg)) { const lv = Math.min(3, Math.max(1, +tg[1] - 2)); const t1 = inline(x).replace(/\n/g, " ").trim(); if (t1) lines.push(prefix + "#".repeat(lv) + " " + t1); }
        else if (tg === "UL" || tg === "OL") { let k = 0; x.querySelectorAll(":scope > li").forEach((li: N) => { const t1 = inline(li).replace(/\n/g, " ").trim(); if (t1) lines.push(prefix + (tg === "OL" ? `${++k}. ` : "- ") + t1); }); }
        else if (tg === "BLOCKQUOTE") block(x, prefix + "> ");
        else if (tg === "PRE") { lines.push(prefix + "```"); x.textContent.replace(/\n$/, "").split("\n").forEach((l: string) => lines.push(prefix + l.replace(/^```/, "'''"))); lines.push(prefix + "```"); }
        else if (tg === "HR") lines.push(prefix + "---");
        else block(x, prefix);
      } else {
        const piece = x.nodeType === 1 ? inline({ childNodes: [x] }) : x.nodeType === 3 ? chatMdEscape(x.nodeValue.replace(/\u00a0/g, " ")) : "";
        buf = (buf || "") + piece;
      }
    });
    end();
  };
  block(root, "");
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  while (lines.length && !lines[0].trim()) lines.shift();
  return lines.join("\n");
}
// Markdown into the editor: as shown, with mentions as chips.
export function chatMdEditHtml(md: string): string {
  return chatMdHtml(md, null).replace(/<span class="chatat[^"]*" data-person="([^"]*)" data-pname="([^"]*)">[^<]*<\/span>/g, (_a: string, who: string, name: string) => `<span class="chatat" contenteditable="false" data-mention="${who}">${name}</span>`)
    .replace(/<span class="chatat[^"]*">([^<]*)<\/span>/g, (_a: string, name: string) => `<span class="chatat" contenteditable="false" data-mention="everyone">${name}</span>`)
    .replace(/<p>/g, "<div>").replace(/<\/p>/g, "</div>");
}
