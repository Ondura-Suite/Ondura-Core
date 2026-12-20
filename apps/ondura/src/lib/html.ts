// HTML handling for untrusted mail content.

import { escapeHtml } from "./format";

const DROP_ELEMENTS = "script,iframe,frame,frameset,object,embed,applet,link,meta,base,form,input,button,textarea,select,style,title,svg,math,template,noscript";

/**
 * Sanitises mail HTML for insertion into the app document (compose editor).
 * Parsing with DOMParser creates an inert document, so nothing executes
 * while we clean it.
 */
export function sanitizeHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll(DROP_ELEMENTS).forEach((el) => el.remove());
  doc.querySelectorAll("*").forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      // Browsers drop tabs, line breaks and other control characters from
      // URLs, so "java\tscript:" still runs: compare without them.
      const value = attr.value.replace(/[\s\x00-\x1f]/g, "").toLowerCase();
      if (name.startsWith("on") || name === "srcset" || name === "srcdoc" || name === "formaction") el.removeAttribute(attr.name);
      else if ((name === "href" || name === "src" || name === "xlink:href" || name === "action" || name === "poster" || name === "data") && /^(javascript|vbscript|data:text|data:application)/.test(value)) {
        el.removeAttribute(attr.name);
      }
    }
  });
  return doc.body.innerHTML;
}

// Messages whose pictures from the web the user chose to load (until the
// app is closed): printing such a message may load them too.
const remoteAllowed = new Set<string>();

export function allowRemoteFor(messageId: string): void {
  remoteAllowed.add(messageId);
}

export function remoteAllowedFor(messageId: string): boolean {
  return remoteAllowed.has(messageId);
}

/** True if the HTML references images or other resources from the web. */
export function hasRemoteContent(html: string): boolean {
  return /<img[^>]+src\s*=\s*["']?\s*https?:/i.test(html) || /url\(\s*["']?https?:/i.test(html);
}

/**
 * Builds the `srcdoc` for the sandboxed reading-pane iframe. A strict CSP
 * blocks scripts and (unless allowed) remote images, which are commonly used
 * as tracking pixels.
 */
export function buildMailDocument(body: { html: string | null; text: string | null }, allowRemote: boolean): string {
  const img = allowRemote ? "data: cid: https: http:" : "data: cid:";
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src ${img}; font-src data:${allowRemote ? " https:" : ""}; media-src 'none'`;
  const content = body.html ?? `<pre class="ondura-plain">${linkify(escapeHtml(body.text ?? ""))}</pre>`;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<base target="_blank">
<style>
  html,body{margin:0;padding:0;background:#fff;color:#242424}
  body{font-family:"Segoe UI",system-ui,sans-serif;font-size:14px;line-height:1.45;padding:4px 2px;overflow-wrap:anywhere}
  .ondura-plain{white-space:pre-wrap;font-family:inherit;margin:0}
  img{max-width:100%;height:auto}
  a{color:#3b5bdb}
  blockquote{margin:0 0 0 .8em;padding-left:.8em;border-left:2px solid #c8c8c8;color:#424242}
</style></head><body>${content}</body></html>`;
}

function linkify(escaped: string): string {
  return escaped.replace(/\bhttps?:\/\/[^\s<>"]+/g, (url) => `<a href="${url}">${url}</a>`);
}

/**
 * The background a mail paints behind its content, if it brings its own, so
 * our padding around it can take that colour instead of showing a white frame.
 * Looks at the body (bgcolor, inline style or the mail's own stylesheet) and
 * at what is painted just inside the left and right edges of the content:
 * newsletters often colour only an outer table. Returns null when the edges
 * stay white or transparent (a centred card on white keeps the white paper).
 */
export function mailBackdrop(doc: Document): string | null {
  const win = doc.defaultView;
  const body = doc.body;
  if (!win || !body) return null;
  const opaque = (c: string) => {
    const m = /rgba?\(([^)]*)\)/.exec(c);
    if (!m) return false;
    const parts = m[1].split(/[\s,/]+/).filter(Boolean);
    return parts.length < 4 || parseFloat(parts[3]) > 0.9;
  };
  const isWhite = (c: string) => /^rgba?\(\s*255[\s,]+255[\s,]+255[\s,)\/]/.test(c);
  const attr = body.getAttribute("bgcolor");
  if (attr) {
    const probe = doc.createElement("span");
    probe.style.color = attr;
    if (probe.style.color) return probe.style.color;
  }
  const bodyBg = win.getComputedStyle(body).backgroundColor;
  if (opaque(bodyBg) && !isWhite(bodyBg)) return bodyBg;
  // What is painted at a point: the first opaque background from there up.
  const paintedAt = (x: number, y: number): string | null => {
    let el = doc.elementFromPoint(x, y);
    while (el && el !== body && el !== doc.documentElement) {
      const bg = win.getComputedStyle(el).backgroundColor;
      if (opaque(bg)) return bg;
      el = el.parentElement;
    }
    return null;
  };
  const cs = win.getComputedStyle(body);
  const r = body.getBoundingClientRect();
  const left = r.left + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth) + 2;
  const right = r.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth) - 3;
  const top = r.top + parseFloat(cs.paddingTop) + parseFloat(cs.borderTopWidth);
  const bottom = Math.min(win.innerHeight, r.bottom - parseFloat(cs.paddingBottom)) - 3;
  if (right <= left || bottom <= top) return null;
  const ys = [top + 4, top + (bottom - top) / 2, bottom].filter((y) => y > top && y <= bottom);
  let found: string | null = null;
  for (const y of ys) {
    for (const x of [left, right]) {
      const bg = paintedAt(x, y);
      if (!bg || isWhite(bg)) return null;
      if (found && found !== bg) return null;
      found = bg;
    }
  }
  return found;
}
