// Markdown of the Ondura Server's documents (notebook pages) and the HTML
// of the notes editor, both ways. The server's dialect: headings, bold,
// italic, strikethrough, inline code, links, pictures, bullet and numbered
// lists, task lists, quotes, code blocks and horizontal rules. Task list
// items become to-do paragraphs of the editor (`data-tag="to-do"`).

import { cutEnd } from "../../lib/linear";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Quotes and lists inside each other are followed this deep. */
const MAX_NESTED = 30;

/** Inline Markdown → HTML. */
function inline(text: string): string {
  // Finished pieces, which the patterns below must not touch any more.
  const codes: string[] = [];
  const back = (s: string) => s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => codes[+i]);
  const keep = (html: string) => {
    codes.push(back(html));
    return `\u0000${codes.length - 1}\u0000`;
  };
  let s = text.replace(/`([^`]+)`/g, (_, c: string) => keep(`<code>${esc(c)}</code>`)).replace(/\\([*_`~[\]\\#>!-])/g, (_, c: string) => keep(esc(c)));
  s = esc(s);
  s = s.replace(/!\[([^\][]*)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, (_, alt: string, src: string) => keep(`<img src="${src}" alt="${alt}">`));
  s = s.replace(/\[([^\][]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, (_, t: string, href: string) => (/^(https?:|mailto:|\/)/i.test(href) ? `${keep(`<a href="${href}">`)}${t}</a>` : t));
  s = s.replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_, a?: string, b?: string) => `<strong>${a ?? b}</strong>`);
  s = s.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, (_, p: string, t: string) => `${p}<em>${t}</em>`);
  s = s.replace(/(^|[\s(])_([^_\s][^_]*)_(?=$|[\s.,;:!?)])/g, (_, p: string, t: string) => `${p}<em>${t}</em>`);
  s = s.replace(/~~([^~]+)~~/g, "<s>$1</s>");
  return back(s);
}

/** Text of a heading without the `##` that may close it. */
function heading(text: string): string {
  const all = text.trimEnd();
  const open = cutEnd(all, "#");
  return !open || /\s/.test(open.slice(-1)) ? open.trimEnd() : all;
}

/** Markdown → editor HTML. */
export function markdownToHtml(md: string): string {
  return blocks(md.replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/\u0000/g, ""), 0);
}

function blocks(md: string, depth: number): string {
  const lines = md.split("\n");
  if (depth > MAX_NESTED) return `<p>${lines.map(esc).join("<br>")}</p>`;
  const out: string[] = [];
  let i = 0;
  const listItem = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^(```|~~~)\s*(\S*)/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith(fence[1])) body.push(lines[i++]);
      i++;
      out.push(`<pre><code${fence[2] ? ` class="language-${esc(fence[2])}"` : ""}>${esc(body.join("\n"))}</code></pre>`);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      out.push(`<h${h[1].length}>${inline(heading(h[2]))}</h${h[1].length}>`);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push("<hr>");
      i++;
      continue;
    }
    if (line.startsWith(">")) {
      const body: string[] = [];
      while (i < lines.length && lines[i].startsWith(">")) body.push(lines[i++].replace(/^>\s?/, ""));
      out.push(`<blockquote>${blocks(body.join("\n"), depth + 1)}</blockquote>`);
      continue;
    }
    const task = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line);
    if (task) {
      out.push(`<p data-tag="${task[1] === " " ? "to-do" : "to-do:completed"}">${inline(task[2])}</p>`);
      i++;
      continue;
    }
    const li = listItem.exec(line);
    if (li) {
      const ordered = /\d/.test(li[2]);
      const items: string[] = [];
      while (i < lines.length) {
        const m = listItem.exec(lines[i]);
        if (!m || /^\s*[-*+]\s+\[[ xX]\]/.test(lines[i]) || /\d/.test(m[2]) !== ordered || m[1].length > li[1].length) {
          // Indented items belong to the item before.
          if (m && m[1].length > li[1].length && items.length) {
            const nested: string[] = [];
            while (i < lines.length && (listItem.exec(lines[i])?.[1].length ?? -1) > li[1].length) nested.push(lines[i++].slice(li[1].length + 2));
            items[items.length - 1] = `${items[items.length - 1].slice(0, -"</li>".length)}${blocks(nested.join("\n"), depth + 1)}</li>`;
            continue;
          }
          break;
        }
        items.push(`<li><p>${inline(m[3])}</p></li>`);
        i++;
      }
      out.push(ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|>|```|~~~)/.test(lines[i]) && !listItem.test(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    out.push(`<p>${para.map(inline).join("<br>")}</p>`);
  }
  return out.join("");
}

/** Editor HTML → Markdown. */
export function htmlToMarkdown(html: string): string {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  const blocks: string[] = [];
  for (const el of Array.from(doc.body.childNodes)) {
    const md = block(el, "");
    if (md !== null) blocks.push(md);
  }
  return (
    blocks
      .join("\n\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim() + "\n"
  );
}

/** Text whose marks stay text. */
const marks = (text: string) => text.replace(/([*_`~[\]\\])/g, "\\$1");

function inlineMd(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return marks(node.textContent ?? "");
  if (!(node instanceof Element)) return "";
  const inner = () => Array.from(node.childNodes).map(inlineMd).join("");
  switch (node.tagName) {
    case "STRONG":
    case "B":
      return wrap(inner(), "**");
    case "EM":
    case "I":
      return wrap(inner(), "*");
    case "S":
    case "DEL":
    case "STRIKE":
      return wrap(inner(), "~~");
    case "CODE":
      return `\`${node.textContent ?? ""}\``;
    case "A": {
      const href = node.getAttribute("href") ?? "";
      return href ? `[${inner()}](${href})` : inner();
    }
    case "IMG": {
      const src = node.getAttribute("data-src") || node.getAttribute("src") || "";
      return src ? `![${marks(node.getAttribute("alt") ?? "")}](${src})` : "";
    }
    case "BR":
      return "\n";
    default:
      return inner();
  }
}

/** Marks around text, keeping outer spaces outside (`** x**` is not bold). */
function wrap(text: string, mark: string): string {
  const inner = text.trim();
  const at = text.length - text.trimStart().length;
  return inner ? `${text.slice(0, at)}${mark}${inner}${mark}${text.slice(at + inner.length)}` : text;
}

function block(node: Node, indent: string): string | null {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent?.trim() ? inlineMd(node) : null;
  if (!(node instanceof Element)) return null;
  const text = () => Array.from(node.childNodes).map(inlineMd).join("").replace(/\n/g, `\n${indent}`);
  const tag = node.tagName;
  if (/^H[1-6]$/.test(tag)) return `${"#".repeat(+tag[1])} ${text()}`;
  if (tag === "P" || tag === "DIV") {
    const t = node.getAttribute("data-tag");
    if (t?.startsWith("to-do")) return `- [${t.endsWith(":completed") ? "x" : " "}] ${text()}`;
    return text();
  }
  if (tag === "HR") return "---";
  if (tag === "PRE") return `\`\`\`\n${node.textContent ?? ""}\n\`\`\``;
  if (tag === "BLOCKQUOTE") {
    const inner = Array.from(node.childNodes)
      .map((c) => block(c, ""))
      .filter((x): x is string => x !== null)
      .join("\n\n");
    return inner
      .split("\n")
      .map((l) => `> ${l}`.trimEnd())
      .join("\n");
  }
  if (tag === "UL" || tag === "OL") {
    let n = 1;
    return Array.from(node.children)
      .filter((li) => li.tagName === "LI")
      .map((li) => {
        const mark = tag === "OL" ? `${n++}.` : "-";
        const parts: string[] = [];
        for (const c of Array.from(li.childNodes)) {
          if (c instanceof Element && (c.tagName === "UL" || c.tagName === "OL")) parts.push(`\n${block(c, `${indent}  `)}`);
          else {
            const b = block(c, `${indent}  `);
            if (b !== null) parts.push(parts.length ? `\n${indent}  ${b}` : b);
          }
        }
        return `${indent}${mark} ${parts.join("")}`;
      })
      .join("\n");
  }
  if (tag === "TABLE") {
    const rows = Array.from(node.querySelectorAll("tr")).map((tr) => Array.from(tr.children).map((c) => Array.from(c.childNodes).map(inlineMd).join("").replace(/\|/g, "\\|").replace(/\n/g, " ").trim()));
    if (!rows.length) return null;
    const head = `| ${rows[0].join(" | ")} |\n|${rows[0].map(() => " --- ").join("|")}|`;
    return [head, ...rows.slice(1).map((r) => `| ${r.join(" | ")} |`)].join("\n");
  }
  if (tag === "IMG") return inlineMd(node);
  return text();
}
