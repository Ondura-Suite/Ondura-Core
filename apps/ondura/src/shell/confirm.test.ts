import { describe, expect, it } from "vitest";
import { parts } from "./confirm";

const sources = import.meta.glob<string>(["../**/*.ts", "../**/*.tsx", "!../**/*.test.ts", "!../**/*.test.tsx"], { eager: true, query: "?raw", import: "default" });

describe("questions", () => {
  it("never use the browser's confirm or alert", () => {
    // In the desktop app both are replaced by functions that answer later
    // (tauri-plugin-dialog): a question asked with confirm() is never waited for.
    expect(Object.keys(sources).length).toBeGreaterThan(300);
    const found: string[] = [];
    for (const [file, text] of Object.entries(sources)) {
      text.split("\n").forEach((line, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        // lib/api.ts: the native question, and the browser's in the preview, where it waits.
        if (/^\s*async confirm\(|if \(!isTauri\) return window\.confirm\(/.test(line)) return;
        if (/(?<![.\w])(?:window\.)?(?:confirm|alert)\((?!\))/.test(line)) found.push(`${file}:${i + 1}`);
      });
    }
    expect(found).toEqual([]);
  });

  it("put the question into the title and the rest into the text", () => {
    expect(parts("Diese Antwort löschen?", "Löschen")).toEqual(["Diese Antwort löschen?", ""]);
    expect(parts("Den Termin mit Dr. Berg absagen? Die Person bekommt eine Absage.", "Absagen")).toEqual(["Den Termin mit Dr. Berg absagen?", "Die Person bekommt eine Absage."]);
    expect(parts("Das PDF ist signiert. Die Signaturen werden ungültig. Trotzdem fortfahren?", "Fortfahren")).toEqual(["Trotzdem fortfahren?", "Das PDF ist signiert. Die Signaturen werden ungültig."]);
  });

  it("don't cut inside the name of a page or plan", () => {
    expect(parts("Seite „Wer kommt? Alle“ löschen?", "Löschen")).toEqual(["Seite „Wer kommt? Alle“ löschen?", ""]);
    expect(parts("Seite „Rechnung Nr. 5“ löschen?", "Löschen")).toEqual(["Seite „Rechnung Nr. 5“ löschen?", ""]);
    expect(parts("Plan „Wer? Was?“ löschen? Das kann nicht rückgängig gemacht werden.", "Löschen")).toEqual(["Plan „Wer? Was?“ löschen?", "Das kann nicht rückgängig gemacht werden."]);
    // Too long for a title, which doesn't scroll.
    const long = `Seite „${"a".repeat(5000)}“ löschen?`;
    expect(parts(long, "Löschen")).toEqual(["Löschen", long]);
  });
});
