// HTML handling for untrusted mail content.

import { escapeHtml } from "./format";

const DROP_ELEMENTS = "script,iframe,frame,frameset,object,embed,applet,link,meta,base,form,input,button,textarea,select,style,title,svg";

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
      const value = attr.value.trim().toLowerCase();
      if (name.startsWith("on") || name === "srcset" || name === "formaction") el.removeAttribute(attr.name);
      else if ((name === "href" || name === "src" || name === "xlink:href") && (value.startsWith("javascript:") || value.startsWith("data:text"))) {
        el.removeAttribute(attr.name);
      }
    }
  });
  return doc.body.innerHTML;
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
 * The background a mail paints behind its content, if it brings its own: the
 * colour of the body (bgcolor or style) or of a wrapper that spans (nearly) the
 * whole width, found by walking down the widest child. Newsletters often set a
 * dark colour on an outer table only, so our white body padding would show as
 * a white frame around them. Returns null when the mail keeps the default.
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
  const attr = body.getAttribute("bgcolor");
  if (attr) {
    const probe = doc.createElement("span");
    probe.style.color = attr;
    if (probe.style.color) return probe.style.color;
  }
  const bodyBg = body.style.backgroundColor || body.style.background;
  if (bodyBg) return win.getComputedStyle(body).backgroundColor;
  const width = body.clientWidth;
  let el: Element | null = body;
  for (let depth = 0; el && depth < 8; depth++) {
    if (el !== body) {
      const bg = win.getComputedStyle(el).backgroundColor;
      if (opaque(bg)) return el.getBoundingClientRect().width >= width * 0.9 ? bg : null;
    }
    let widest: Element | null = null;
    let best = 0;
    for (const kid of Array.from(el.children)) {
      const r = kid.getBoundingClientRect();
      if (r.height > 0 && r.width > best) { best = r.width; widest = kid; }
    }
    el = best >= width * 0.9 ? widest : null;
  }
  return null;
}
