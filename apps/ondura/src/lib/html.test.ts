// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { allowRemoteFor, buildMailDocument, remoteAllowedFor, sanitizeHtml } from "./html";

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
    expect(remoteAllowedFor("m1")).toBe(false);
    allowRemoteFor("m1");
    expect(remoteAllowedFor("m1")).toBe(true);
    expect(remoteAllowedFor("m2")).toBe(false);
  });
});
