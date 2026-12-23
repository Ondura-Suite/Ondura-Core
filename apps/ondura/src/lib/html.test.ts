// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { allowRemoteFor, buildMailDocument, draftHtml, htmlToSend, loadsRemote, mailTarget, quotedHtml, sanitizeHtml } from "./html";
import type { MessageDetail } from "./types";

describe("sanitizeHtml", () => {
  it("drops script URLs also when they are split by whitespace", () => {
    for (const html of [`<a href="java\tscript:alert(1)">x</a>`, `<a href="java&#x0A;script:alert(1)">x</a>`, `<a href="  JAVASCRIPT:alert(1)">x</a>`, `<a href="data:application/xhtml+xml,x">x</a>`]) {
      expect(sanitizeHtml(html)).toBe("<a>x</a>");
    }
  });

  it("drops handlers, forms and foreign content", () => {
    const out = sanitizeHtml(`<p onclick="x()">a</p><math><mtext>m</mtext></math><form action="javascript:x()"><button>b</button></form><iframe srcdoc="x"></iframe>`);
    expect(out).toBe("<p>a</p>");
  });
});

describe("pictures from the web", () => {
  it("are held back until the user loads them, also in a print", () => {
    const body = { html: '<img src="https://tracker.example/p.gif">', text: null };
    const csp = (doc: string) => /Content-Security-Policy" content="([^"]*)"/.exec(doc)![1];
    expect(csp(buildMailDocument(body, false))).toContain("img-src data: cid:;");
    expect(csp(buildMailDocument(body, true))).toContain("img-src data: cid: https: http:;");
    const mail = (id: string, encrypted = false) => ({ summary: { id }, body: { security: encrypted ? { encrypted } : null } }) as unknown as MessageDetail;
    expect(loadsRemote(mail("m1"), false)).toBe(false);
    allowRemoteFor("m1");
    expect(loadsRemote(mail("m1"), false)).toBe(true);
    expect(loadsRemote(mail("m2"), false)).toBe(false);
    // The setting to always load them, and an encrypted message.
    expect(loadsRemote(mail("m2"), true)).toBe(true);
    expect(loadsRemote(mail("m3", true), true)).toBe(false);
    allowRemoteFor("m3");
    expect(loadsRemote(mail("m3", true), false)).toBe(true);
  });
});

describe("links of a message", () => {
  it("ask for a new window, whatever the message says", () => {
    const html = '<a href="\n https://a.example/1" target="_self" rel="opener"><img alt="x"></a><map><area href="//a.example/2"></map><a href="www.a.example">w</a><a href="javascript:x()">j</a><a href="page.html">p</a>';
    const doc = new DOMParser().parseFromString(buildMailDocument({ html, text: null }, false), "text/html");
    const links = [...doc.querySelectorAll("a, area")].map((a) => ["href", "target", "rel"].map((n) => a.getAttribute(n)));
    const out = (url: string) => [url, "_blank", "noopener noreferrer"];
    expect(links.slice(0, 3)).toEqual([out("https://a.example/1"), out("https://a.example/2"), out("https://www.a.example")]);
    expect(links.slice(3).map((l) => l[0])).toEqual([null, null]);
  });

  it("lead to the web or to an address only", () => {
    expect(["HTTPS://a.example", "mailto:a@a.example", "file:///etc/passwd", "ms-word:x", "data:text/html,x", "#top", "", null].map(mailTarget)).toEqual(["HTTPS://a.example", "mailto:a@a.example", null, null, null, null, null, null]);
  });
});

describe("quoted messages in the compose editor", () => {
  const mail =
    '<div id="root" class="fixed" contenteditable="false"><a name="top">x</a><img src="https://tracker.example/p.gif" alt="Logo"><img src="data:image/png;base64,AAAA">' +
    '<table background="//tracker.example/b.png"><tbody><tr><td style="color: red; background-image: url(https://tracker.example/c.png)">y</td></tr></tbody></table></div>';

  it("load nothing from the web that the reading pane held back", () => {
    const held = quotedHtml(mail, false);
    const doc = new DOMParser().parseFromString(held, "text/html");
    const pictures = Array.from(doc.querySelectorAll("img"), (i) => i.getAttribute("src"));
    expect(pictures).toEqual([null, "data:image/png;base64,AAAA"]);
    expect(doc.querySelector("table")!.hasAttribute("background")).toBe(false);
    expect(doc.querySelector("td")!.getAttribute("style")).not.toContain("tracker");
    expect(doc.querySelector("td")!.getAttribute("style")).toContain("red");
    expect(doc.querySelector("[id],[name],[class],[contenteditable]")).toBe(null);
  });

  it("go out with their pictures", () => {
    const sent = htmlToSend(quotedHtml(mail, false));
    const doc = new DOMParser().parseFromString(sent, "text/html");
    expect(doc.querySelector("img")!.getAttribute("src")).toBe("https://tracker.example/p.gif");
    expect(doc.querySelector("table")!.getAttribute("background")).toBe("//tracker.example/b.png");
    expect(doc.querySelector("td")!.getAttribute("style")).toMatch(/red.*tracker\.example\/c\.png/);
    expect(doc.querySelector("a")!.getAttribute("name")).toBe("top");
    expect(sent).not.toContain("data-ondura-held");
  });

  it("show the pictures the user loaded", () => {
    expect(quotedHtml(mail, true)).toContain('src="https://tracker.example/p.gif"');
  });

  it("can't bring an address of their own to put back", () => {
    const own = `<p data-ondura-held='{"src":"https://tracker.example/z.png"}'>x</p>`;
    expect(htmlToSend(quotedHtml(own, false))).toBe("<p>x</p>");
    expect(sanitizeHtml(own)).toBe("<p>x</p>");
  });

  it("stay held back in a draft that is opened again, the user's own pictures don't", () => {
    const draft = '<div class="ondura-signature"><img src="https://example.org/logo.png"></div><blockquote><img src="https://tracker.example/p.gif"></blockquote>';
    const doc = new DOMParser().parseFromString(draftHtml(draft, false), "text/html");
    expect(doc.querySelector(".ondura-signature img")!.getAttribute("src")).toBe("https://example.org/logo.png");
    expect(doc.querySelector("blockquote img")!.hasAttribute("src")).toBe(false);
    expect(htmlToSend(draftHtml(draft, false))).toBe(draft);
  });
});
