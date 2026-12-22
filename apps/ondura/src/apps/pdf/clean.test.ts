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
