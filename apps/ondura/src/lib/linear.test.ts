// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { cutEnd, hasTags, nameAndAddress, withoutTags } from "./linear";
import { hasRemoteContent } from "./html";
import { meetingLink } from "./ondura";
import { addressesIn } from "./onduraPeople";
import { parseAddresses } from "./format";
import { plainName } from "./files";
import { htmlToMarkdown, markdownToHtml } from "../apps/notes/markdown";
import { forOneNote, htmlText } from "../apps/notes/editor";
import { firstLink } from "../apps/meet/chatmanage";
import { ommlToLatex } from "../apps/text/math";
import { formatValue, isDateFormat } from "../apps/sheets/format";
import { linkForm, linkTarget, placeOf } from "../apps/sheets/reviewDialogs";

describe("text helpers", () => {
  it("do what the patterns did", () => {
    expect(cutEnd("Satz...!?", ".,;:!?")).toBe("Satz");
    expect(cutEnd("...", ".")).toBe("");
    expect(hasTags("a < b und c > d")).toBe(false);
    expect(hasTags("a <b>fett")).toBe(true);
    expect(hasTags("a <b")).toBe(false);
    expect(withoutTags("<p>a<br/>b</p> 1 < 2").replace(/\s+/g, " ").trim()).toBe("a b 1 < 2");
    expect(nameAndAddress('"Anna B." <anna@x.de>')).toEqual({ name: "Anna B.", email: "anna@x.de" });
    expect(nameAndAddress("<anna@x.de>")).toEqual({ name: null, email: "anna@x.de" });
    expect(nameAndAddress("anna@x.de")).toBe(null);
    expect(nameAndAddress("Anna <>")).toBe(null);
  });

  it("find pictures of the web, meetings, links and addresses", () => {
    expect(hasRemoteContent('<p><img alt="x" src="https://x.de/a.png"></p>')).toBe(true);
    expect(hasRemoteContent("<IMG width=1 SRC = 'http://x.de/a.png'>")).toBe(true);
    expect(hasRemoteContent('<div style="background: url( \'https://x.de/a.png\')">')).toBe(true);
    expect(hasRemoteContent('<img src="cid:1"><a href="https://x.de">src="https://x.de"</a>')).toBe(false);
    expect(meetingLink("Hier: https://x.de/meet/join/abc_1-2, bis dann")).toBe("https://x.de/meet/join/abc_1-2");
    expect(meetingLink("https://x.de/ und (https://y.de/meet/join/a)")).toBe("https://y.de/meet/join/a");
    expect(meetingLink("https://x.de/meet/")).toBe(null);
    expect(firstLink("siehe https://x.de/a?b=1...!")).toBe("https://x.de/a?b=1");
    expect(addressesIn("Anna <anna@x.de>, max@x.de; @niemand")).toEqual(["anna@x.de", "max@x.de"]);
    expect(parseAddresses('"Anna B." <anna@x.de>; max@x.de')).toEqual([
      { name: "Anna B.", email: "anna@x.de" },
      { name: null, email: "max@x.de" },
    ]);
  });

  it("answer at once on prepared text", () => {
    const n = 400_000;
    const many = (s: string) => s.repeat(Math.ceil(n / s.length));
    const quick = (what: string, f: () => unknown) => {
      const from = performance.now();
      f();
      expect(performance.now() - from, what).toBeLessThan(3000);
    };
    quick("mail, spaces", () => hasRemoteContent(`<img src=${many(" ")}`));
    quick("mail, tags", () => hasRemoteContent(many("<img src ")));
    quick("event", () => hasTags(`<${many("a")}`));
    quick("event, meeting", () => meetingLink(many("https://")));
    quick("event, rooms", () => meetingLink(`https://${many("/meet/join/")}`));
    quick("chat, link", () => firstLink(`https://a${many(".")}b`));
    quick("addresses", () => addressesIn(many("a")));
    quick("address list", () => parseAddresses(many("<")));
    quick("file name", () => plainName(`a${many(".")}b`, "x"));
    for (const s of ["[", "![", "[a](", "![a](x", "`", "*a ", "__", "~~", "# ", "> ", "- [ ] ", "\u2028- "]) {
      quick(`note ${JSON.stringify(s)}`, () => markdownToHtml(many(s)));
      quick(`note line ${JSON.stringify(s)}`, () => markdownToHtml(`# ${many(s)}x\u2028`));
    }
    quick("note, spaces", () => markdownToHtml(`# a${many(" ")}b`));
    quick("note, list", () => markdownToHtml(Array.from({ length: 900 }, (_, i) => `${" ".repeat(i)}- $\`$'$&`).join("\n")));
    quick("OneNote", () => forOneNote(many("<mark<colgroup>")));
    quick("OneNote text", () => htmlText(many("<")));
    for (const s of ["<", "<!--", "<?", '<a b="', "<a b='<a", ' b="1"', "</a", "<a "]) quick(`formula ${s}`, () => ommlToLatex(many(s)));
    for (const s of ["[", "@", "0", ",", '"', "d", "0,", "h:"]) {
      quick(`number format ${s}`, () => [formatValue("Text", many(s)), formatValue(1.5, many(s)), isDateFormat(many(s))]);
      quick(`number format 255 ${s}`, () => formatValue(many("x"), `;;;${s.repeat(120)}`));
    }
  });
});

describe("texts in tables", () => {
  it("keep what the cell says", () => {
    const accounting = '_-* #,##0.00 €_-;-* #,##0.00 €_-;_-* "-"?? €_-;_-@_-';
    expect(formatValue('US$& "Rest"', accounting).text).toBe(' US$& "Rest" ');
    expect(formatValue("5", '0;0;0;"Nr. "@\\!@').text).toBe("Nr. 5!5");
    expect(formatValue("5", "0.00").text).toBe("5");
    expect(formatValue(1234.5, "#,##0.00 €").text).toBe("1.234,50 €");
    expect(formatValue(1234.5, `0${"x".repeat(300)}`).text).toBe("1234,5");
  });

  it("split links into the workbook", () => {
    expect(placeOf("#'Blatt 1'!A1")).toEqual({ sheet: "Blatt 1", cell: "A1" });
    expect(placeOf("#'Anna''s !'!B2:C3")).toEqual({ sheet: "Anna's !", cell: "B2:C3" });
    expect(placeOf("#Blatt!A1")).toEqual({ sheet: "Blatt", cell: "A1" });
    expect(placeOf("#Bereich")).toEqual({ sheet: null, cell: "Bereich" });
    const form = { ...linkForm("#'Anna''s'!B2", "x", undefined, ["Blatt"]) };
    expect([form.sheet, linkTarget(form)]).toEqual(["Anna's", "#'Anna''s'!B2"]);
  });
});

describe("notes in Markdown", () => {
  it("keep text with dollar signs, brackets and nested lists", () => {
    expect(markdownToHtml("- a\n  - US$& und $`\n- c")).toBe("<ul><li><p>a</p><ul><li><p>US$&amp; und $`</p></li></ul></li><li><p>c</p></li></ul>");
    expect(markdownToHtml("[Wiki](https://x.de/a_(b)) und [a [b](https://y.de)")).toBe('<p><a href="https://x.de/a_(b)">Wiki</a> und [a <a href="https://y.de">b</a></p>');
    expect(markdownToHtml("## Titel ##")).toBe("<h2>Titel</h2>");
    expect(markdownToHtml("# C#")).toBe("<h1>C#</h1>");
    expect(markdownToHtml("> a\n> > b")).toBe("<blockquote><p>a</p><blockquote><p>b</p></blockquote></blockquote>");
  });

  it("stop at a sensible depth", () => {
    expect(markdownToHtml(`${">".repeat(50_000)} a`)).toContain("a</p>");
    expect(markdownToHtml(Array.from({ length: 500 }, (_, i) => `${"  ".repeat(i)}- ${i}`).join("\n"))).toContain("499");
  });

  it("come back as they were", () => {
    for (const md of ["**a** *b* ~~c~~", "- a\n- b", "> a", "[x](https://x.de/a_(b))"]) expect(htmlToMarkdown(markdownToHtml(md)).trim()).toBe(md);
  });
});
