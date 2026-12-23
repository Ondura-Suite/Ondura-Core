// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, StandardFonts, decodePDFRawStream } from "@cantoo/pdf-lib";
import { decrypt, deletePages, duplicatePages, encrypt, extractPages, insertDocuments, isEncrypted, reorderPages, replaceWithImages, writeMetadata } from "./ops";

const N = (name: string) => PDFName.of(name);
const WORDS = ["eins", "zwei", "drei"];

/** Three pages, each with a text, a form field, a comment, a bookmark and texts for screen readers. */
async function book(): Promise<Uint8Array> {
  const d = await PDFDocument.create({ updateMetadata: false });
  const { context } = d;
  const font = await d.embedFont(StandardFonts.Helvetica);
  const reg = (o: Record<string, unknown>) => context.register(context.obj(o as Record<string, string>));
  const text = (s: string) => PDFString.of(s);
  const root = context.nextRef();
  const form = context.nextRef();
  const fields: PDFRef[] = [];
  const parts: PDFRef[] = [];
  const pages = WORDS.map((w, i) => {
    const p = d.addPage([300 + i, 400]);
    p.drawText(`Text ${w}`, { x: 20, y: 300, size: 12, font });
    p.node.set(N("Thumb"), context.register(context.stream(`Vorschau ${w}`)));
    parts.push(reg({ Type: "StructElem", S: "P", P: root, Pg: p.ref, K: i === 1 ? [0, { Type: "MCR", MCID: 1 }] : 0, ActualText: text(`Gesprochen ${w}`) }));
    return p;
  });
  pages.forEach((p, i) => {
    const field = reg({ Type: "Annot", Subtype: "Widget", FT: "Tx", T: text(`Feld${i}`), V: text(`Wert ${WORDS[i]}`), Parent: form, P: p.ref, Rect: [10, 10, 90, 30] });
    fields.push(field);
    const note = reg({ Type: "Annot", Subtype: "Text", Contents: text(`Notiz ${WORDS[i]}`), Rect: [10, 40, 30, 60] });
    // Links lead to the page before and the one after.
    const links = [i - 1, i + 1].filter((k) => pages[k]).map((k) => reg({ Type: "Annot", Subtype: "Link", Rect: [0, 0, 9, 9], Dest: [pages[k].ref, "Fit"] }));
    p.node.set(N("Annots"), context.obj([field, note, ...links]));
  });
  context.assign(form, context.obj({ T: text("Formular"), Kids: fields }));
  const both = reg({ Type: "StructElem", S: "Sect", P: root, Alt: text("Gesprochen eins zwei drei"), K: parts });
  context.assign(root, context.obj({ Type: "StructTreeRoot", K: [both] }));
  d.catalog.set(N("StructTreeRoot"), root);
  d.catalog.set(N("AcroForm"), context.obj({ Fields: [form], XFA: context.register(context.stream("<x>Wert eins Wert zwei Wert drei</x>")) }));
  // The third chapter is a part of the second one, and is found by its name.
  const [one, two, three] = pages.map((p, i) => reg({ Title: text(`Kapitel ${WORDS[i]}`), ...(i < 2 ? { Dest: [p.ref, "Fit"] } : { A: { S: "GoTo", D: text("Ziel") } }) }));
  const put = (ref: PDFRef, more: Record<string, PDFRef | number>) => Object.entries(more).forEach(([k, v]) => (context.lookup(ref) as PDFDict).set(N(k), typeof v === "number" ? PDFNumber.of(v) : v));
  const outlines = reg({ Type: "Outlines" });
  put(outlines, { First: one, Last: two, Count: 3 });
  put(one, { Parent: outlines, Next: two });
  put(two, { Parent: outlines, Prev: one, First: three, Last: three, Count: 1 });
  put(three, { Parent: two });
  d.catalog.set(N("Outlines"), outlines);
  d.catalog.set(N("Names"), context.obj({ Dests: { Kids: [reg({ Names: [text("Ziel"), reg({ D: [pages[2].ref, "Fit"] })] })] } }));
  return d.save({ useObjectStreams: false });
}

/** Three pages, each with a picture and a word of its own, that share one list of everything, as many programs write it. */
async function sharing(): Promise<Uint8Array> {
  const d = await PDFDocument.create({ updateMetadata: false });
  const { context } = d;
  const text = (s: string) => PDFString.of(s);
  const list = context.nextRef();
  const stream = (s: string, dict: Record<string, unknown> = {}) => context.register(context.flateStream(s, dict as Record<string, string>));
  const picture = (w: string) => stream(`Bild ${w}`, { Type: "XObject", Subtype: "Image", Width: 1, Height: 1 });
  const form = (s: string, more: Record<string, unknown> = {}) => stream(s, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 9, 9], ...more });
  const XObject: Record<string, unknown> = {};
  const Properties: Record<string, unknown> = {};
  const Font: Record<string, unknown> = { F0: { Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" } };
  const Pattern: Record<string, unknown> = {};
  const ExtGState: Record<string, unknown> = {};
  WORDS.forEach((w, i) => {
    XObject[`Im ${i}`] = picture(w);
    XObject[`Deep${i}`] = picture(`tief ${w}`);
    // Two forms draw the second picture: one with the list all have, one with none.
    XObject[`Own${i}`] = form(`/Deep${i} Do`, { Resources: list });
    XObject[`None${i}`] = form(`/P${i} BDC (x) Tj EMC /T${i} 9 Tf (a) Tj /G${i} gs`);
    Properties[`P${i}`] = { ActualText: text(`Genannt ${w}`) };
    // Letters drawn by hand, a pattern, and a mask, with nothing of their own.
    Font[`T${i}`] = { Type: "Font", Subtype: "Type3", FontMatrix: [1, 0, 0, 1, 0, 0], CharProcs: { a: stream(`/Pat${i} scn (${w}) Tj`) } };
    Pattern[`Pat${i}`] = stream(`(Muster ${w}) Tj`, { Type: "Pattern", PatternType: 1, BBox: [0, 0, 9, 9] });
    ExtGState[`G${i}`] = { Type: "ExtGState", SMask: { S: "Luminosity", G: form(`(Maske ${w}) Tj /Own${i} Do`) } };
  });
  context.assign(list, context.obj({ XObject, Properties, Font, Pattern, ExtGState, ProcSet: ["PDF"] } as unknown as Record<string, string>));
  const tree = d.catalog.Pages();
  WORDS.forEach((_, i) => {
    const p = d.addPage([300 + i, 400]);
    p.node.delete(N("Resources"));
    p.node.set(N("Contents"), context.obj([stream(`q /Im#20${i} Do Q BT /F0 9`), stream(` Tf ET /None${i} Do`)]));
    p.node.set(N("PieceInfo"), context.obj({ Prog: { Private: text("Alles: eins zwei drei") } }));
  });
  tree.set(N("Resources"), list);
  d.catalog.set(N("AcroForm"), context.obj({ Fields: [], DR: list }));
  d.catalog.set(N("PieceInfo"), context.obj({ Prog: { Private: text("Alles: eins zwei drei") } }));
  const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:xmpGImg="http://ns.adobe.com/xap/1.0/g/img/"><xmp:CreatorTool>Ondura</xmp:CreatorTool><xmp:Thumbnails><rdf:Alt><rdf:li><xmpGImg:image>eins zwei drei</xmpGImg:image></rdf:li></rdf:Alt></xmp:Thumbnails></rdf:Description></rdf:RDF></x:xmpmeta>`;
  d.catalog.set(N("Metadata"), context.register(context.stream(xmp, { Type: "Metadata", Subtype: "XML" })));
  return d.save({ useObjectStreams: false });
}

/** What the resources of the pages name. */
async function names(b: Uint8Array) {
  const d = await PDFDocument.load(b);
  return d.getPages().map((p) => ["XObject", "Font"].flatMap((k) => p.node.Resources()?.lookupMaybe(N(k), PDFDict)?.keys().map((x) => x.decodeText()) ?? []).join(" "));
}

/** Which of the words stand anywhere in the file, shown or not, apart from `known`. */
async function inside(bytes: Uint8Array, known = ""): Promise<string[]> {
  const d = await PDFDocument.load(bytes, { updateMetadata: false });
  let all = new TextDecoder("latin1").decode(bytes);
  for (const [, o] of d.context.enumerateIndirectObjects()) {
    all += o.toString();
    if (o instanceof PDFRawStream) all += new TextDecoder("latin1").decode(decodePDFRawStream(o).decode());
  }
  all = all.replace(/<([0-9A-Fa-f]{4,})>/g, (_, h: string) => h.replace(/../g, (x) => String.fromCharCode(parseInt(x, 16))));
  if (known) all = all.split(known).join("");
  return WORDS.filter((w) => all.includes(w));
}
/** The bookmarks as text, those of a lower level in brackets, with the number each level states. */
async function bookmarks(b: Uint8Array): Promise<string> {
  const d = await PDFDocument.load(b);
  const level = (up?: PDFDict): string => {
    let out = "";
    let last: PDFRef | undefined;
    for (let r = up?.get(N("First")) as PDFRef | undefined; r; r = d.context.lookup(r, PDFDict).get(N("Next")) as PDFRef | undefined) {
      const o = d.context.lookup(r, PDFDict);
      expect(o.get(N("Prev"))).toBe(last);
      out += ` ${o.lookup(N("Title"), PDFString).decodeText()}${o.get(N("Dest")) || o.get(N("A")) ? "" : "?"}${level(o)}`;
      last = r;
    }
    expect(up?.get(N("Last"))).toBe(last);
    return out && ` ${up!.get(N("Count"))}(${out.trim()})`;
  };
  return level(d.catalog.lookup(N("Outlines"), PDFDict)).trim();
}
const widths = async (b: Uint8Array) => (await PDFDocument.load(b)).getPages().map((p) => p.getWidth());

// A white picture of 4 by 4 pixels.
const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAD0lEQVR4nGP4jwQYiOMAANuQL9FuRbCyAAAAAElFTkSuQmCC"), (c) => c.charCodeAt(0));

describe("what is gone from a PDF is gone from the file", () => {
  it("has everything in it at first", async () => {
    expect(await inside(await book())).toEqual(WORDS);
  });
  it("redacts", async () => {
    const out = await replaceWithImages(await book(), new Map([[1, png]]));
    expect(await inside(out, "Kapitel zwei")).toEqual(["eins", "drei"]);
    // The page itself is still there, also for the bookmarks and links that lead to it.
    expect(await widths(out)).toEqual([300, 301, 302]);
    const d = await PDFDocument.load(out);
    const link = d.getPage(0).node.lookup(N("Annots"), PDFArray).lookup(2, PDFDict);
    expect(link.lookup(N("Dest"), PDFArray).get(0)).toBe(d.getPage(1).ref);
  });
  it("deletes pages", async () => {
    expect(await inside(await deletePages(await book(), [0]))).toEqual(["zwei", "drei"]);
    expect(await inside(await deletePages(await book(), [0, 2]))).toEqual(["zwei"]);
  });
  it("deletes the bookmarks of deleted pages", async () => {
    expect(await bookmarks(await book())).toBe("3(Kapitel eins Kapitel zwei 1(Kapitel drei))");
    expect(await bookmarks(await deletePages(await book(), [0]))).toBe("2(Kapitel zwei 1(Kapitel drei))");
    expect(await bookmarks(await deletePages(await book(), [2]))).toBe("2(Kapitel eins Kapitel zwei)");
    expect(await bookmarks(await deletePages(await book(), [1, 2]))).toBe("1(Kapitel eins)");
    // One with others below it stays for them.
    expect(await bookmarks(await deletePages(await book(), [1]))).toBe("3(Kapitel eins Kapitel zwei? 1(Kapitel drei))");
  });
  it("takes out pages", async () => {
    expect(await inside(await extractPages(await book(), [1]))).toEqual(["zwei"]);
  });
  it("also after pages were copied, moved and put together", async () => {
    let b = await duplicatePages(await book(), [0]);
    expect(await widths(b)).toEqual([300, 300, 301, 302]);
    b = await insertDocuments(b, [await book()], 4);
    b = await reorderPages(b, [6, 5, 4, 3, 2, 1, 0]);
    expect(await widths(b)).toEqual([302, 301, 300, 302, 301, 300, 300]);
    expect(await inside(b)).toEqual(WORDS);
    expect(await inside(await deletePages(b, [0, 1, 3, 4]))).toEqual(["eins"]);
  });
  it("moves pages with what they have from their group, and links follow", async () => {
    const d = await PDFDocument.load(await book());
    // Page 3 in a group of its own that turns its pages.
    const [, , p] = d.getPages();
    const tree = d.catalog.Pages();
    const group = d.context.register(d.context.obj({ Type: "Pages", Kids: [p.ref], Count: 1, Rotate: 90, Parent: d.catalog.get(N("Pages")) }));
    p.node.set(N("Parent"), group);
    tree.set(N("Kids"), d.context.obj([...d.getPages().slice(0, 2).map((x) => x.ref), group]));
    const out = await PDFDocument.load(await reorderPages(await d.save(), [2, 0, 1]));
    expect(out.getPages().map((x) => [x.getWidth(), x.getRotation().angle])).toEqual([[302, 90], [300, 0], [301, 0]]);
    const link = out.getPage(0).node.lookup(N("Annots"), PDFArray).lookup(2, PDFDict);
    expect(link.lookup(N("Dest"), PDFArray).get(0)).toBe(out.getPage(2).ref);
    expect(out.getForm().getFields().length).toBe(3);
  });
  it("leaves pages that share a list only what they use", async () => {
    const own = (i: number) => `Im ${i} None${i} Own${i} F0 T${i}`;
    const file = await sharing();
    expect(await inside(file)).toEqual(WORDS);
    const two = await deletePages(file, [0]);
    expect(await inside(two)).toEqual(["zwei", "drei"]);
    expect(await names(two)).toEqual([own(1), own(2)]);
    expect(await inside(await deletePages(file, [0, 2]))).toEqual(["zwei"]);
    expect(await inside(await extractPages(file, [1]))).toEqual(["zwei"]);
    // What a page is copied from keeps all it had.
    const three = await duplicatePages(file, [1]);
    expect(await names(three)).toEqual([expect.stringContaining("Im 2"), own(1), own(1), expect.stringContaining("Im 0")]);
    expect(await inside(await deletePages(three, [1, 2]))).toEqual(["eins", "drei"]);
    expect(await inside(await replaceWithImages(file, new Map([[1, png]])))).toEqual(["eins", "drei"]);
    // Nothing else of the properties is lost.
    const d = await PDFDocument.load(two);
    expect(new TextDecoder().decode((d.catalog.lookup(N("Metadata")) as PDFRawStream).contents)).toContain("Ondura");
    // All of it is still drawn: the form in the form, the letters, the pattern in them, the mask.
    const d1 = await PDFDocument.load(await extractPages(file, [1]));
    const at = (...way: string[]) => way.reduce((o, k) => (o as PDFDict | PDFRawStream).constructor === PDFDict ? (o as PDFDict).lookup(N(k))! : (o as PDFRawStream).dict.lookup(N(k))!, d1.getPage(0).node.Resources()! as unknown);
    expect((at("ExtGState", "G1", "SMask", "G") as PDFRawStream).dict.get(N("Subtype"))).toBe(N("Form"));
    expect(at("Pattern", "Pat1")).toBeInstanceOf(PDFRawStream);
    expect(at("XObject", "Own1", "Resources", "XObject", "Deep1")).toBeInstanceOf(PDFRawStream);
  });
  it("says so when what is redacted could still be on a page it can't read", async () => {
    const d = await PDFDocument.load(await sharing());
    (d.getPage(2).node.lookup(N("Contents"), PDFArray).lookup(0) as PDFRawStream).dict.set(N("Filter"), N("JBIG2Decode"));
    const file = await d.save();
    await expect(replaceWithImages(file, new Map([[1, png]]))).rejects.toThrow(/nicht lesen/);
    // A page that is only taken out doesn't have to be a secret.
    expect(await names(await deletePages(file, [1]))).toEqual(["Im 0 None0 Own0 F0 T0", expect.stringContaining("Im 1")]);
  });
  it("changes both sets of properties", async () => {
    const d = await PDFDocument.load(await book());
    d.setAuthor("eins");
    const xmp = `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/"><pdf:Keywords>alt</pdf:Keywords><dc:creator><rdf:Seq><rdf:li>Anna Alt</rdf:li></rdf:Seq></dc:creator><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Alter Titel</rdf:li></rdf:Alt></dc:title><pdf:Producer>Ondura</pdf:Producer></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;
    d.catalog.set(N("Metadata"), d.context.register(d.context.stream(new TextEncoder().encode(xmp), { Type: "Metadata", Subtype: "XML" })));
    const out = await PDFDocument.load(await writeMetadata(await d.save(), { title: "Neu & gut", author: "", subject: "", keywords: "a, b" }), { updateMetadata: false });
    const now = new TextDecoder().decode((out.catalog.lookup(N("Metadata")) as PDFRawStream).contents);
    expect(now).toContain("Neu &amp; gut");
    expect(now).toContain("Ondura");
    expect(now).toContain("a, b");
    for (const old of ["Anna", "Alter", ">alt<", "creator"]) expect(now).not.toContain(old);
  });
  it("protects a PDF/A with a password", async () => {
    const d = await PDFDocument.load(await book());
    await d.convertToPDFA({ conformance: "2B" });
    const pdfA = await d.save();
    await expect(PDFDocument.load(pdfA).then((x) => x.encrypt({ userPassword: "x" }))).rejects.toThrow(/PDF\/A/);
    const out = await encrypt(pdfA, { openPassword: "x", printing: true, copying: true, modifying: true });
    expect(await isEncrypted(out)).toBe(true);
    expect(await widths(await decrypt(out, "x"))).toEqual([300, 301, 302]);
  });
});
