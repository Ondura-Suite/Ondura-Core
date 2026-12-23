// HTML handling for untrusted mail content.

import { escapeHtml } from "./format";
import type { MessageDetail } from "./types";

const DROP_ELEMENTS = "script,iframe,frame,frameset,object,embed,applet,link,meta,base,form,input,button,textarea,select,style,title,svg,math,template,noscript";

/** Where the compose editor keeps what a quoted message may not have there (see `quotedHtml`). */
const HELD = "data-ondura-held";

/**
 * Sanitises mail HTML for insertion into the app document (compose editor).
 * Parsing with DOMParser creates an inert document, so nothing executes
 * while we clean it.
 */
export function sanitizeHtml(html: string): string {
  const doc = parseHtml(html);
  doc.querySelectorAll(DROP_ELEMENTS).forEach((el) => el.remove());
  doc.querySelectorAll("*").forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      // Browsers drop tabs, line breaks and other control characters from
      // URLs, so "java\tscript:" still runs: compare without them.
      const value = attr.value.replace(/[\s\x00-\x1f]/g, "").toLowerCase();
      if (name.startsWith("on") || name === "srcset" || name === "srcdoc" || name === "formaction" || name === HELD) el.removeAttribute(attr.name);
      else if ((name === "href" || name === "src" || name === "xlink:href" || name === "action" || name === "poster" || name === "data") && /^(javascript|vbscript|data:text|data:application)/.test(value)) {
        el.removeAttribute(attr.name);
      }
    }
  });
  return doc.body.innerHTML;
}

/** Attributes that would let a foreign element pass for a part of the app or change how the editor behaves. */
const EDITOR_ATTRIBUTES = ["class", "slot", "contenteditable", "tabindex", "autofocus", "accesskey", "popover"];
/** Names within the message (jump marks); in the app's page they could stand for something else. */
const NAME_ATTRIBUTES = ["id", "name"];
/** Attributes the browser loads something for. */
const LOADING_ATTRIBUTES = ["src", "background", "poster", "lowsrc"];
const HELD_ATTRIBUTES = [...NAME_ATTRIBUTES, ...LOADING_ATTRIBUTES];

const isLocal = (url: string) => /^(?:data|blob|cid):/i.test(url.trim());
/** Whether a style property loads something from the web. A variable can hold an address written in any way. */
function loadsFromWeb(property: string, value: string): boolean {
  if (property.startsWith("--")) return true;
  if (!/(?:url|src|image|image-set|cross-fade)\(/i.test(value)) return false;
  return !/^url\(\s*["']?(?:data|blob|cid):[^()]*\)$/i.test(value);
}

const parseHtml = (html: string) => new DOMParser().parseFromString(html, "text/html");

/** Moves names and (unless they may be loaded) addresses on the web from an element into `HELD`. */
function hold(el: HTMLElement, loadRemote: boolean): void {
  const held: Record<string, string> = {};
  const take = (name: string, value: string) => {
    held[name] = value;
    el.removeAttribute(name);
  };
  for (const name of NAME_ATTRIBUTES) {
    const value = el.getAttribute(name);
    if (value !== null) take(name, value);
  }
  if (!loadRemote) {
    for (const name of LOADING_ATTRIBUTES) {
      const value = el.getAttribute(name);
      if (value !== null && !isLocal(value)) take(name, value);
    }
    const styles: string[] = [];
    for (const property of Array.from(el.style ?? [])) {
      const value = el.style.getPropertyValue(property);
      if (!loadsFromWeb(property, value)) continue;
      styles.push(`${property}: ${value}${el.style.getPropertyPriority(property) ? " !important" : ""}`);
      el.style.removeProperty(property);
    }
    if (styles.length) held.style = styles.join("; ");
  }
  if (Object.keys(held).length) el.setAttribute(HELD, JSON.stringify(held));
}

/**
 * Someone else's message as the quote of a reply or forward. The compose
 * editor is part of the app's own page: pictures from the web would load
 * there at once, also those the reading pane held back (tracking pixels).
 * Unless `loadRemote`, their addresses are kept aside; `htmlToSend` puts them
 * back into the message that is sent.
 */
export function quotedHtml(html: string, loadRemote: boolean): string {
  const doc = parseHtml(sanitizeHtml(html));
  doc.body.querySelectorAll<HTMLElement>("*").forEach((el) => {
    for (const name of EDITOR_ATTRIBUTES) el.removeAttribute(name);
    hold(el, loadRemote);
  });
  return doc.body.innerHTML;
}

/** The user's own message, opened again: what it quotes is treated like in `quotedHtml`. */
export function draftHtml(html: string, loadRemote: boolean): string {
  const doc = parseHtml(sanitizeHtml(html));
  doc.body.querySelectorAll<HTMLElement>("blockquote, blockquote *").forEach((el) => hold(el, loadRemote));
  return doc.body.innerHTML;
}

/** The editor's content with everything `quotedHtml` kept aside (put back without loading anything). */
export function htmlToSend(html: string): string {
  if (!html.includes(HELD)) return html;
  const doc = parseHtml(html);
  doc.body.querySelectorAll(`[${HELD}]`).forEach((el) => {
    let held: Record<string, unknown> | null = null;
    try {
      held = JSON.parse(el.getAttribute(HELD) ?? "") as Record<string, unknown> | null;
    } catch {
      /* nothing to put back */
    }
    el.removeAttribute(HELD);
    for (const name of HELD_ATTRIBUTES) {
      const value = held?.[name];
      if (typeof value === "string" && !el.hasAttribute(name)) el.setAttribute(name, value);
    }
    if (typeof held?.style === "string") {
      const own = (el.getAttribute("style") ?? "").trim().replace(/;$/, "");
      el.setAttribute("style", own ? `${own}; ${held.style}` : held.style);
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

/**
 * Whether the pictures of a message may come from the web: the user chose so
 * for this message, or always loads them. "Always" leaves out encrypted
 * messages: one that was changed on its way could hand its decrypted text to
 * a foreign server inside the address of a picture.
 */
export function loadsRemote(detail: MessageDetail, always: boolean): boolean {
  return remoteAllowed.has(detail.summary.id) || (always && !detail.body.security?.encrypted);
}

/** True if the HTML references images or other resources from the web. */
export function hasRemoteContent(html: string): boolean {
  for (const tag of html.match(/<img\b[^<>]*/gi) ?? []) if (/\bsrc\s*=[\s"']*https?:/i.test(tag)) return true;
  return /url\([\s"']*https?:/i.test(html);
}

/** Where a link of a message leads, or null if it leads nowhere outside it. */
export function mailTarget(href: string | null): string | null {
  // Browsers drop line breaks and tabs from addresses, newsletters have them.
  const url = (href ?? "").replace(/[\t\r\n]/g, "").trim();
  if (/^(?:https?:\/\/|mailto:)/i.test(url)) return url;
  if (url.startsWith("//")) return `https:${url}`;
  return /^www\./i.test(url) ? `https://${url}` : null;
}

/** The message with links that all ask for a new window (the host opens those in the browser). */
function mailLinks(html: string): string {
  const doc = parseHtml(html);
  doc.querySelectorAll("a[href], area[href]").forEach((a) => {
    const url = mailTarget(a.getAttribute("href"));
    if (!url) return a.removeAttribute("href");
    a.setAttribute("href", url);
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noopener noreferrer");
  });
  return doc.documentElement.outerHTML;
}

/**
 * Builds the `srcdoc` for the sandboxed reading-pane iframe. A strict CSP
 * blocks scripts and (unless allowed) remote images, which are commonly used
 * as tracking pixels.
 */
export function buildMailDocument(body: { html: string | null; text: string | null }, allowRemote: boolean): string {
  const img = allowRemote ? "data: cid: https: http:" : "data: cid:";
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src ${img}; font-src data:${allowRemote ? " https:" : ""}; media-src 'none'`;
  const content = body.html !== null ? mailLinks(body.html) : `<pre class="ondura-plain">${linkify(escapeHtml(body.text ?? ""))}</pre>`;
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
