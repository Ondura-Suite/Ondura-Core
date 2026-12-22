// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { htmlToMarkdown, markdownToHtml } from "./markdown";

const MD = `# Projekt

Ein **wichtiger** Satz mit *Betonung*, ~~alt~~ und \`code\`.
Siehe [Website](https://ondura.mirranet.de).

- Erstens
- Zweitens
  - Unterpunkt

1. Eins
2. Zwei

- [ ] Offen
- [x] Erledigt

> Zitat

\`\`\`
let x = 1;
\`\`\`

---

![Bild](/mail/api/image/abc)
`;

describe("markdown", () => {
  it("renders the server's dialect", () => {
    const html = markdownToHtml(MD);
    expect(html).toContain("<h1>Projekt</h1>");
    expect(html).toContain("<strong>wichtiger</strong>");
    expect(html).toContain("<em>Betonung</em>");
    expect(html).toContain("<s>alt</s>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain('<a href="https://ondura.mirranet.de">Website</a>');
    expect(html).toContain("<ul><li><p>Erstens</p></li><li><p>Zweitens</p><ul><li><p>Unterpunkt</p></li></ul></li></ul>");
    expect(html).toContain("<ol><li><p>Eins</p></li><li><p>Zwei</p></li></ol>");
    expect(html).toContain('<p data-tag="to-do">Offen</p><p data-tag="to-do:completed">Erledigt</p>');
    expect(html).toContain("<blockquote><p>Zitat</p></blockquote>");
    expect(html).toContain("<pre><code>let x = 1;</code></pre>");
    expect(html).toContain("<hr>");
    expect(html).toContain('<img src="/mail/api/image/abc" alt="Bild">');
  });

  it("goes back and forth without losing anything", () => {
    const once = htmlToMarkdown(markdownToHtml(MD));
    expect(htmlToMarkdown(markdownToHtml(once))).toBe(once);
    expect(once).toContain("- [x] Erledigt");
    expect(once).toContain("**wichtiger**");
    expect(once).toContain("  - Unterpunkt");
  });

  it("keeps text of nested lists as it is", () => {
    const md = "- Preis $& und $` und $1\n  - unten $& und $`\n    - ganz unten $$\n- weiter\n";
    const html = markdownToHtml(md);
    expect(html).toBe("<ul><li><p>Preis $&amp; und $` und $1</p><ul><li><p>unten $&amp; und $`</p><ul><li><p>ganz unten $$</p></li></ul></li></ul></li><li><p>weiter</p></li></ul>");
    // Quotes without end: the deepest ones stay text.
    const deep = markdownToHtml(`${">".repeat(100_000)} tief`);
    expect(deep.split("<blockquote>").length).toBeLessThan(50);
    expect(deep).toContain("&gt; tief");
  });

  it("reads headings, pictures and links", () => {
    expect(markdownToHtml("## Titel ##  \n# C#\n### ###")).toBe("<h2>Titel</h2><h1>C#</h1><h3></h3>");
    expect(markdownToHtml("[Wiki](https://de.wikipedia.org/wiki/A_(b_c)) [x](javascript:alert)")).toBe('<p><a href="https://de.wikipedia.org/wiki/A_(b_c)">Wiki</a> x</p>');
    expect(htmlToMarkdown(markdownToHtml("![a \\[b\\] c](/mail/api/image/x)")).trim()).toBe("![a \\[b\\] c](/mail/api/image/x)");
    // Marks inside an address don't format it, and nothing gets out of it.
    expect(markdownToHtml('[a](https://x.example/**b**"onclick=1)')).toBe('<p><a href="https://x.example/**b**&quot;onclick=1">a</a></p>');
    expect(markdownToHtml("a\u00000\u0000b `c`")).toBe("<p>a0b <code>c</code></p>");
    expect(markdownToHtml("eins\u2028- zwei")).toBe("<p>eins</p><ul><li><p>zwei</p></li></ul>");
    expect(htmlToMarkdown("<p>a<strong>  b </strong>c<em>  </em></p>").trim()).toBe("a  **b** c");
  });

  it("escapes and unescapes marks in text", () => {
    const md = htmlToMarkdown("<p>2 * 3 = 6 und a_b_c</p>");
    expect(md.trim()).toBe("2 \\* 3 = 6 und a\\_b\\_c");
    expect(markdownToHtml(md)).toBe("<p>2 * 3 = 6 und a_b_c</p>");
  });

  it("keeps where pictures come from", () => {
    expect(htmlToMarkdown('<p><img src="blob:x" data-src="/mail/api/image/t1" alt=""></p>').trim()).toBe("![](/mail/api/image/t1)");
  });
});
