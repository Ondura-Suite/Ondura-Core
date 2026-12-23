// What a PDF file still carries of things its pages no longer show. Taking a
// page out of the list, or putting a picture in its place, leaves what was on
// it in the file, where anyone can read it. Here it goes for good.

import { PDFArray, PDFDict, PDFFlateStream, PDFHexString, PDFInvalidObject, PDFName, PDFNumber, PDFPageLeaf, PDFRawStream, PDFRef, PDFStream, PDFString, decodePDFRawStream, type PDFDocument, type PDFObject, type PDFPage } from "@cantoo/pdf-lib";
import { tl } from "../../lib/i18n";

const N = (name: string) => PDFName.of(name);

/** The pages the document really has (its page tree). */
function pageRefs(doc: PDFDocument): Set<PDFRef> {
  const pages = new Set<PDFRef>();
  const seen = new Set<PDFObject>();
  const todo: (PDFObject | undefined)[] = [doc.catalog.get(N("Pages"))];
  while (todo.length) {
    const raw = todo.pop();
    const node = doc.context.lookup(raw);
    if (!(node instanceof PDFDict) || seen.has(node)) continue;
    seen.add(node);
    const kids = node.lookup(N("Kids"));
    if (kids instanceof PDFArray) for (const k of kids.asArray()) todo.push(k);
    else if (raw instanceof PDFRef) pages.add(raw);
  }
  return pages;
}

/**
 * Removes every object nothing in the document uses any more. pdf-lib writes
 * all objects it has read, also those of removed pages, replaced contents and
 * earlier versions of the file.
 */
export function sweep(doc: PDFDocument) {
  const { context } = doc;
  // Links, bookmarks and form fields may still name a page that is none any more.
  const pages = pageRefs(doc);
  for (const [ref, o] of context.enumerateIndirectObjects()) {
    if (!pages.has(ref) && (o instanceof PDFPageLeaf || (o instanceof PDFDict && o.get(N("Type")) === N("Page")))) context.delete(ref);
  }
  const { Root, Info, Encrypt, ID } = context.trailerInfo;
  const used = new Set<PDFRef>();
  const todo: (PDFObject | undefined)[] = [Root, Info, Encrypt, ID];
  while (todo.length) {
    const o = todo.pop();
    if (o instanceof PDFRef) {
      if (used.has(o)) continue;
      used.add(o);
      todo.push(context.lookup(o));
    } else if (o instanceof PDFDict) {
      for (const v of o.values()) todo.push(v);
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) todo.push(o.get(i));
    } else if (o instanceof PDFStream) {
      todo.push(o.dict);
    } else if (o instanceof PDFInvalidObject) {
      // Written as it was read: what it names has to stay.
      const bytes = new Uint8Array(o.sizeInBytes());
      o.copyBytesInto(bytes, 0);
      for (const m of new TextDecoder("latin1").decode(bytes).matchAll(/\b(\d{1,10}) (\d{1,5}) R\b/g)) todo.push(PDFRef.of(Number(m[1]), Number(m[2])));
    }
  }
  for (const [ref] of context.enumerateIndirectObjects()) if (!used.has(ref)) context.delete(ref);
}

/**
 * Takes these pages out of what all pages share: the form (with the values of
 * their fields), the structure for screen readers (which can repeat texts and
 * describe pictures), previews of the document, and lists of pictures. Called
 * while the pages still have their annotations and contents. With `strict` it
 * is an error when that can't be told for another page.
 */
export function detach(doc: PDFDocument, pages: PDFPage[], strict = false) {
  const widgets = new Set<PDFObject>();
  for (const p of pages) {
    const annots = p.node.lookup(N("Annots"));
    if (annots instanceof PDFArray) for (const a of annots.asArray()) widgets.add(a);
  }
  dropFields(doc, widgets);
  dropStructure(doc, new Set(pages.map((p) => p.ref)));
  const left = doc.getPages().filter((p) => !pages.includes(p));
  dropPreviews(doc, left);
  ownResources(doc, left, pages, strict);
}

interface Branch {
  /** As its parent names it: mostly a reference. */
  raw: PDFObject;
  dict: PDFDict;
  kids: Branch[];
  gone: boolean;
}

function dropFields(doc: PDFDocument, widgets: Set<PDFObject>) {
  const { context } = doc;
  const form = doc.catalog.lookup(N("AcroForm"));
  const top = form instanceof PDFDict ? form.lookup(N("Fields")) : undefined;
  if (!(form instanceof PDFDict) || !(top instanceof PDFArray) || !widgets.size) return;
  // Parents stand before their children: backwards, the children are settled first.
  const all: Branch[] = [];
  const seen = new Set<PDFDict>();
  const read = (list: PDFObject | undefined): Branch[] => {
    const out: Branch[] = [];
    if (!(list instanceof PDFArray)) return out;
    for (const raw of list.asArray()) {
      const dict = context.lookup(raw);
      if (!(dict instanceof PDFDict) || seen.has(dict)) continue;
      seen.add(dict);
      out.push({ raw, dict, kids: [], gone: false });
    }
    for (const b of out) all.push(b);
    return out;
  };
  const roots = read(top);
  for (let i = 0; i < all.length; i++) all[i].kids = read(all[i].dict.lookup(N("Kids")));
  let any = false;
  for (let i = all.length - 1; i >= 0; i--) {
    const b = all[i];
    const left = b.kids.filter((k) => !k.gone);
    b.gone = widgets.has(b.raw) || (b.kids.length > 0 && !left.length);
    if (b.gone) {
      any = true;
      if (b.raw instanceof PDFRef) context.delete(b.raw);
    } else if (left.length < b.kids.length) {
      b.dict.set(N("Kids"), context.obj(left.map((k) => k.raw)));
    }
  }
  if (!any) return;
  form.set(N("Fields"), context.obj(roots.filter((b) => !b.gone).map((b) => b.raw)));
  // The same form once more, with all its values.
  form.delete(N("XFA"));
  const order = form.lookup(N("CO"));
  if (order instanceof PDFArray) form.set(N("CO"), context.obj(order.asArray().filter((f) => context.lookup(f))));
}

interface Part {
  raw: PDFObject;
  dict: PDFDict;
  /** The page its contents are on. */
  page?: PDFObject;
  /** What it holds: further elements, and marks and objects on a page. */
  kids: (Part | { raw: PDFObject; page?: PDFObject })[];
  changed: boolean;
  gone: boolean;
}

function dropStructure(doc: PDFDocument, pages: Set<PDFRef>) {
  const { context } = doc;
  const root = doc.catalog.lookup(N("StructTreeRoot"));
  if (!(root instanceof PDFDict)) return;
  const onPage = (page?: PDFObject) => page instanceof PDFRef && pages.has(page);
  const top: Part = { raw: root, dict: root, kids: [], changed: false, gone: false };
  const all = [top];
  const seen = new Set<PDFDict>([root]);
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    const k = e.dict.get(N("K"));
    const list = context.lookup(k);
    for (const raw of list instanceof PDFArray ? list.asArray() : k ? [k] : []) {
      const dict = context.lookup(raw);
      const page = dict instanceof PDFDict ? (dict.get(N("Pg")) ?? e.page) : e.page;
      const type = dict instanceof PDFDict ? dict.get(N("Type")) : undefined;
      if (!(dict instanceof PDFDict) || type === N("MCR") || type === N("OBJR")) {
        e.kids.push({ raw, page });
      } else if (!seen.has(dict)) {
        seen.add(dict);
        const kid: Part = { raw, dict, page, kids: [], changed: false, gone: false };
        e.kids.push(kid);
        all.push(kid);
      }
    }
  }
  for (let i = all.length - 1; i >= 0; i--) {
    const e = all[i];
    const left = e.kids.filter((k) => ("dict" in k ? !k.gone : !onPage(k.page)));
    e.changed = left.length < e.kids.length || e.kids.some((k) => "dict" in k && k.changed);
    e.gone = e !== top && !left.length && (e.kids.length > 0 || onPage(e.page));
    if (e.gone) {
      if (e.raw instanceof PDFRef) context.delete(e.raw);
    } else if (e.changed) {
      if (left.length < e.kids.length) e.dict.set(N("K"), context.obj(left.map((k) => k.raw)));
      // These stand for all that was in it.
      for (const key of ["ActualText", "Alt", "E", "T", "AF", "Phoneme"]) e.dict.delete(N(key));
      dropTexts(e.dict);
    }
  }
}

/** Takes texts out of an element's attributes (the summary of a table, say), and what a program noted about it. */
function dropTexts(element: PDFDict) {
  const { context } = element;
  const all = element.lookup(N("A"));
  const plain: PDFDict[] = [];
  for (const raw of all instanceof PDFArray ? all.asArray() : [all]) {
    const a = context.lookup(raw);
    if (!(a instanceof PDFDict) || a.get(N("O")) === N("UserProperties")) continue;
    const copy = context.obj({}) as PDFDict;
    for (const [key, value] of a.entries()) {
      const v = context.lookup(value);
      if (!(v instanceof PDFString || v instanceof PDFHexString)) copy.set(key, value);
    }
    plain.push(copy);
  }
  if (plain.length) element.set(N("A"), context.obj(plain));
  else element.delete(N("A"));
}

/** The lists of a page's resources that lead to something drawn or written. */
const KINDS = ["XObject", "Pattern", "Properties", "Font", "ExtGState"].map(N);
/** Those of them that hold pictures and texts. */
const HOLDING = KINDS.slice(0, 3);
const RESOURCES = N("Resources");

const SLASH = "/".charCodeAt(0);
/** Ends a name in a content: white space and delimiters. */
const ENDS = new Set([..."\0\t\n\f\r ()<>[]{}/%"].map((c) => c.charCodeAt(0)));

/** The names on `list` that stand in a content, whatever it uses them for. */
function* namesIn(data: Uint8Array, list: Map<string, unknown>) {
  for (let i = data.indexOf(SLASH); i >= 0; i = data.indexOf(SLASH, i)) {
    let name = "";
    while (++i < data.length && !ENDS.has(data[i])) name += String.fromCharCode(data[i]);
    if (name.includes("#")) name = name.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
    if (list.has(name)) yield name;
  }
}

/** A stream unpacked. Throws when it is packed in a way that can't be read here. */
function unpacked(s: PDFRawStream): Uint8Array {
  const { dict } = s;
  // Shows nothing: a box that isn't ticked, say.
  if (!s.contents.length) return s.contents;
  const how = dict.lookup(N("DecodeParms"));
  for (const raw of how instanceof PDFArray ? how.asArray() : [how]) {
    const p = dict.context.lookup(raw);
    const predictor = p instanceof PDFDict ? p.lookup(N("Predictor")) : undefined;
    if (predictor instanceof PDFNumber && predictor.asNumber() > 1) throw new Error("Predictor");
  }
  return decodePDFRawStream(s).decode();
}

/**
 * Many programs give all pages one list of pictures, forms and fonts. Leaves
 * these pages, and the forms and patterns they draw, only what they use of it,
 * so that nothing of other pages stays in the file with them. With `gone` this
 * is only done to lists those pages used as well. What can't be read keeps all
 * it has, or is an error when `strict`.
 */
export function ownResources(doc: PDFDocument, pages: PDFPage[], gone?: PDFPage[], strict = false) {
  const { context } = doc;
  const dictOf = (o?: PDFObject) => {
    const x = context.lookup(o);
    return x instanceof PDFStream ? x.dict : x instanceof PDFDict ? x : undefined;
  };

  type Entry = { kind: PDFName; key: PDFName; value: PDFObject };
  const lists = new Map<PDFDict, Map<string, Entry[]>>();
  /** What a list of resources names, by the names as they stand in contents. */
  const listOf = (res: PDFDict) => {
    let list = lists.get(res);
    if (!list) {
      lists.set(res, (list = new Map()));
      for (const kind of KINDS) {
        for (const [key, value] of dictOf(res.get(kind))?.entries() ?? []) {
          const name = key.decodeText();
          const same = list.get(name);
          if (same) same.push({ kind, key, value });
          else list.set(name, [{ kind, key, value }]);
        }
      }
    }
    return list;
  };

  // What the lists of the pages that are gone lead to.
  const leadsTo = (res: PDFDict) => {
    const out: (PDFObject | undefined)[] = [res, ...HOLDING.map((k) => context.lookup(res.get(k)))];
    for (const all of listOf(res).values()) for (const e of all) if (HOLDING.includes(e.kind)) out.push(context.lookup(e.value));
    return out.filter((o): o is PDFObject => !!o);
  };
  const loose = new Set<PDFObject>();
  for (const p of gone ?? []) {
    const res = dictOf(p.node.getInheritableAttribute(RESOURCES));
    if (res && !loose.has(res)) for (const o of leadsTo(res)) loose.add(o);
  }
  const shared = new Map<PDFDict, boolean>();
  const isShared = (res: PDFDict) => {
    let is = shared.get(res);
    if (is === undefined) shared.set(res, (is = !gone || leadsTo(res).some((o) => loose.has(o))));
    return is;
  };

  /** What a page, form or pattern draws, or the letters of a font. */
  const contents = (x: PDFObject): Uint8Array[] => {
    const out: Uint8Array[] = [];
    const read = (raw?: PDFObject) => {
      const s = context.lookup(raw);
      if (s instanceof PDFFlateStream) out.push(s.getUnencodedContents());
      else if (s instanceof PDFRawStream) out.push(unpacked(s));
    };
    if (x instanceof PDFStream) {
      if (x.dict.get(N("Subtype")) !== N("Image")) read(x);
    } else if (x instanceof PDFPageLeaf) {
      const own = x.lookup(N("Contents"));
      for (const c of own instanceof PDFArray ? own.asArray() : [own]) read(c);
      // Notes drawn without resources of their own.
      const notes = x.lookup(N("Annots"));
      for (const note of notes instanceof PDFArray ? notes.asArray() : []) {
        for (const look of dictOf(dictOf(note)?.get(N("AP")))?.values() ?? []) {
          const one = context.lookup(look);
          for (const s of one instanceof PDFDict ? one.values() : [one]) if (!dictOf(s)?.get(RESOURCES)) read(s);
        }
      }
    } else {
      for (const letter of dictOf(dictOf(x)?.get(N("CharProcs")))?.values() ?? []) read(letter);
    }
    return out;
  };

  /** `res` with only what `x` uses of it. */
  const usedBy = (x: PDFObject, res: PDFDict): PDFDict => {
    const list = listOf(res);
    const used = new Set<string>();
    const seen = new Set<PDFObject>([x]);
    const todo = [x];
    while (todo.length) {
      for (const content of contents(todo.pop()!)) {
        for (const name of namesIn(content, list)) {
          if (used.has(name)) continue;
          used.add(name);
          for (const { kind, value } of list.get(name)!) {
            // Forms, patterns and drawn fonts that bring no resources take those they are used with.
            const at = context.lookup(kind === N("ExtGState") ? dictOf(dictOf(value)?.get(N("SMask")))?.get(N("G")) : value);
            if (!at || kind === N("Properties") || seen.has(at) || dictOf(at)?.get(RESOURCES)) continue;
            seen.add(at);
            todo.push(at);
          }
        }
      }
    }
    const own = context.obj({}) as PDFDict;
    for (const [key, value] of res.entries()) if (!KINDS.includes(key)) own.set(key, value);
    for (const name of used) {
      for (const { kind, key, value } of list.get(name)!) {
        if (!own.get(kind)) own.set(kind, context.obj({}));
        own.lookup(kind, PDFDict).set(key, value);
      }
    }
    return own;
  };

  const nodes = pages.map((p) => p.node);
  const seen = new Set<PDFObject>(nodes);
  const todo: PDFObject[] = [...nodes];
  while (todo.length) {
    const x = todo.pop()!;
    const dict = dictOf(x);
    const raw = x instanceof PDFPageLeaf ? x.getInheritableAttribute(RESOURCES) : dict?.get(RESOURCES);
    const res = dictOf(raw);
    if (dict && raw && res && isShared(res)) {
      let own = raw;
      try {
        own = usedBy(x, res);
      } catch {
        if (strict) throw new Error(tl("Eine andere Seite lässt sich nicht lesen. Sie könnte noch enthalten, was geschwärzt werden soll."));
      }
      dict.set(RESOURCES, own);
    }
    const parts = x instanceof PDFArray ? x.asArray() : (dict?.entries() ?? []).filter(([key]) => key !== N("Parent") && key !== N("P")).map(([, v]) => v);
    for (const part of parts) {
      const o = context.lookup(part);
      if (!o || seen.has(o) || !(o instanceof PDFArray || dictOf(o))) continue;
      // Links and notes lead to other pages.
      const type = dictOf(o)?.get(N("Type"));
      if (type === N("Page") || type === N("Pages")) continue;
      seen.add(o);
      todo.push(o);
    }
  }
  if (!gone) return;
  // Every page has its own now.
  for (const node of nodes) {
    for (let up = node.Parent(); up && !seen.has(up); up = up.Parent()) {
      seen.add(up);
      const res = dictOf(up.get(RESOURCES));
      if (res && isShared(res)) up.delete(RESOURCES);
    }
  }
  // Of the form's list only fonts are used by their names, and none that is drawn.
  const form = dictOf(doc.catalog.get(N("AcroForm")));
  const res = dictOf(form?.get(N("DR")));
  if (!form || !res || !isShared(res)) return;
  const own = context.obj({}) as PDFDict;
  for (const [key, value] of res.entries()) if (!KINDS.includes(key)) own.set(key, value);
  const fonts = context.obj({}) as PDFDict;
  for (const [key, value] of dictOf(res.get(N("Font")))?.entries() ?? []) if (dictOf(value)?.get(N("Subtype")) !== N("Type3")) fonts.set(key, value);
  own.set(N("Font"), fonts);
  form.set(N("DR"), own);
}

interface Bookmark {
  ref: PDFRef;
  dict: PDFDict;
  kids: Bookmark[];
  /** How many bookmarks are seen below it. */
  shown: number;
  changed: boolean;
  gone: boolean;
}

/** Removes the bookmarks that lead to these pages: their titles are mostly headings from there. */
export function dropBookmarks(doc: PDFDocument, pages: PDFPage[]) {
  const { context, catalog } = doc;
  const outlines = catalog.get(N("Outlines"));
  const top = context.lookup(outlines);
  if (!(outlines instanceof PDFRef) || !(top instanceof PDFDict)) return;
  const refs = new Set<PDFObject>(pages.map((p) => p.ref));
  const named = namedDests(doc);
  const leadsThere = (b: PDFDict) => {
    const action = b.lookup(N("A"));
    let to = b.lookup(N("Dest")) ?? (action instanceof PDFDict ? action.lookup(N("D")) : undefined);
    if (to instanceof PDFName || to instanceof PDFString || to instanceof PDFHexString) to = context.lookup(named.get(to.decodeText()));
    if (to instanceof PDFDict) to = to.lookup(N("D"));
    const page = to instanceof PDFArray && to.size() ? to.get(0) : undefined;
    return !!page && refs.has(page);
  };
  const entry = (ref: PDFRef, dict: PDFDict): Bookmark => ({ ref, dict, kids: [], shown: 0, changed: false, gone: false });
  const root = entry(outlines, top);
  const all = [root];
  const seen = new Set<PDFObject>([outlines]);
  for (let i = 0; i < all.length; i++) {
    for (let ref = all[i].dict.get(N("First")); ref instanceof PDFRef && !seen.has(ref); ) {
      seen.add(ref);
      const dict = context.lookup(ref);
      if (!(dict instanceof PDFDict)) break;
      const kid = entry(ref, dict);
      all[i].kids.push(kid);
      all.push(kid);
      ref = dict.get(N("Next"));
    }
  }
  for (let i = all.length - 1; i >= 0; i--) {
    const b = all[i];
    const left = b.kids.filter((k) => !k.gone);
    const dead = b !== root && leadsThere(b.dict);
    b.gone = dead && !left.length;
    if (b.gone) {
      context.delete(b.ref);
      continue;
    }
    if (dead) for (const key of ["Dest", "A"]) b.dict.delete(N(key));
    const count = b.dict.lookup(N("Count"));
    const open = b === root || (count instanceof PDFNumber && count.asNumber() > 0);
    const below = left.reduce((n, k) => n + 1 + k.shown, 0);
    b.shown = open ? below : 0;
    b.changed = left.length < b.kids.length || left.some((k) => k.changed);
    if (!b.changed) continue;
    for (const key of ["First", "Last", "Count"]) b.dict.delete(N(key));
    if (!left.length) continue;
    b.dict.set(N("First"), left[0].ref);
    b.dict.set(N("Last"), left[left.length - 1].ref);
    b.dict.set(N("Count"), PDFNumber.of(open ? below : -below));
    left.forEach((k, at) => {
      for (const [key, other] of [["Prev", left[at - 1]], ["Next", left[at + 1]]] as const) {
        if (other) k.dict.set(N(key), other.ref);
        else k.dict.delete(N(key));
      }
    });
  }
}

/** Places in the document that have a name. */
function namedDests(doc: PDFDocument): Map<string, PDFObject> {
  const out = new Map<string, PDFObject>();
  const old = doc.catalog.lookup(N("Dests"));
  if (old instanceof PDFDict) for (const [k, v] of old.entries()) out.set(k.decodeText(), v);
  const names = doc.catalog.lookup(N("Names"));
  const todo = names instanceof PDFDict ? [names.lookup(N("Dests"))] : [];
  const seen = new Set<PDFObject>();
  while (todo.length) {
    const node = todo.pop();
    if (!(node instanceof PDFDict) || seen.has(node)) continue;
    seen.add(node);
    const kids = node.lookup(N("Kids"));
    if (kids instanceof PDFArray) for (const k of kids.asArray()) todo.push(doc.context.lookup(k));
    const list = node.lookup(N("Names"));
    if (!(list instanceof PDFArray)) continue;
    for (let i = 0; i + 1 < list.size(); i += 2) {
      const name = list.lookup(i);
      if (name instanceof PDFString || name instanceof PDFHexString) out.set(name.decodeText(), list.get(i + 1));
    }
  }
  return out;
}

/**
 * The form fields on pages copied from elsewhere, each on its own: through its
 * parent a field would bring along the whole form it belongs to, with what is
 * filled in on all other pages. A program's own copy of the whole document,
 * which can stand with any page, stays behind.
 */
export function standAlone(doc: PDFDocument, pages: PDFPage[]) {
  for (const p of pages) {
    p.node.delete(N("PieceInfo"));
    const annots = p.node.lookup(N("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (const a of annots.asArray()) {
      const widget = doc.context.lookup(a);
      if (!(widget instanceof PDFDict) || widget.get(N("Subtype")) !== N("Widget")) continue;
      const names = [widget.get(N("T"))];
      const seen = new Set<PDFObject>([widget]);
      for (let up = widget.lookup(N("Parent")); up instanceof PDFDict && !seen.has(up); up = up.lookup(N("Parent"))) {
        seen.add(up);
        names.unshift(up.get(N("T")));
        for (const key of ["FT", "Ff", "V", "DV", "DA", "Q", "MaxLen", "Opt", "TU"]) {
          const value = up.get(N(key));
          if (value && !widget.get(N(key))) widget.set(N(key), value);
        }
      }
      const name = names.filter((x) => !!x).pop();
      if (name) widget.set(N("T"), name);
      widget.delete(N("Parent"));
    }
  }
}

const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const DC = "http://purl.org/dc/elements/1.1/";

/** Changes the properties a PDF states as XML (XMP), if they hold `what`. When they can't be read they are dropped. */
function editXmp(doc: PDFDocument, change: (xml: Document, parts: Element[]) => void, what?: RegExp) {
  const key = N("Metadata");
  const raw = doc.catalog.get(key);
  if (!raw) return;
  try {
    const old = doc.context.lookup(raw) as PDFRawStream;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(unpacked(old));
    if (what && !what.test(text)) return;
    const xml = new DOMParser().parseFromString(text, "application/xml");
    change(xml, [...xml.getElementsByTagName("*")].filter((e) => e.namespaceURI === RDF && e.localName === "Description"));
    const made = doc.context.stream(new TextEncoder().encode(new XMLSerializer().serializeToString(xml)), { Type: "Metadata", Subtype: "XML" });
    if (raw instanceof PDFRef) doc.context.assign(raw, made);
    else doc.catalog.set(key, made);
  } catch {
    doc.catalog.delete(key);
  }
}

/** Takes out a property (or all of a namespace), written as an element or as an attribute. */
function dropProperty(parts: Element[], ns: string, name?: string) {
  const is = (x: Element | Attr) => x.namespaceURI === ns && (!name || x.localName === name);
  for (const p of parts) {
    for (const x of [...p.attributes]) if (is(x)) p.removeAttributeNode(x);
    for (const e of [...p.children]) if (is(e)) e.remove();
  }
}

/**
 * A PDF states its properties twice, the second time as XML. Gives that one
 * the same values, so that a name taken out doesn't stay in there.
 */
export function syncXmp(doc: PDFDocument, m: { title: string; author: string; subject: string; keywords: string[] }) {
  editXmp(doc, (xml, parts) => {
    const add = (parent: Element, ns: string, name: string, text?: string) => {
      const e = parent.appendChild(xml.createElementNS(ns, name));
      if (text !== undefined) e.textContent = text;
      return e;
    };
    const list = (name: string, kind: "Alt" | "Seq" | "Bag", values: string[]) => {
      dropProperty(parts, DC, name);
      if (!values.length) return;
      const items = add(add(parts[0], DC, `dc:${name}`), RDF, `rdf:${kind}`);
      for (const v of values) {
        const li = add(items, RDF, "rdf:li", v);
        if (kind === "Alt") li.setAttribute("xml:lang", "x-default");
      }
    };
    list("title", "Alt", m.title ? [m.title] : []);
    list("description", "Alt", m.subject ? [m.subject] : []);
    list("creator", "Seq", m.author ? [m.author] : []);
    list("subject", "Bag", m.keywords);
    const pdf = "http://ns.adobe.com/pdf/1.3/";
    dropProperty(parts, pdf, "Keywords");
    if (m.keywords.length) add(parts[0], pdf, "pdf:Keywords", m.keywords.join(", "));
  });
}

/** An encrypted file is no PDF/A any more, whatever it was before. */
export function noPdfA(doc: PDFDocument) {
  editXmp(doc, (_, parts) => dropProperty(parts, "http://www.aiim.org/pdfa/ns/id/"));
}

/**
 * What programs keep of the whole document: their own copy of it, with the
 * catalog or a page, and small pictures of its pages among the properties.
 */
function dropPreviews(doc: PDFDocument, pages: PDFPage[]) {
  for (const d of [doc.catalog, ...pages.map((p) => p.node)]) d.delete(N("PieceInfo"));
  const xmp = "http://ns.adobe.com/xap/1.0/";
  editXmp(
    doc,
    (xml, parts) => {
      dropProperty(parts, xmp, "Thumbnails");
      const picture = (x: Element | Attr) => x.namespaceURI === `${xmp}g/img/`;
      if ([...xml.getElementsByTagName("*")].some((e) => picture(e) || [...e.attributes].some(picture))) throw new Error("XMP");
    },
    /Thumbnails|g\/img\//,
  );
}
