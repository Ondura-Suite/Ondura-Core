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

  it("escapes and unescapes marks in text", () => {
    const md = htmlToMarkdown("<p>2 * 3 = 6 und a_b_c</p>");
    expect(md.trim()).toBe("2 \\* 3 = 6 und a\\_b\\_c");
    expect(markdownToHtml(md)).toBe("<p>2 * 3 = 6 und a_b_c</p>");
  });

  it("keeps where pictures come from", () => {
    expect(htmlToMarkdown('<p><img src="blob:x" data-src="/mail/api/image/t1" alt=""></p>').trim()).toBe("![](/mail/api/image/t1)");
  });
});
