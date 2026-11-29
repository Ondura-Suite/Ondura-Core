// Plan templates that come with Ondura (the same as in the server's web
// app). Days count from the plan's start; `after` are positions of the
// tasks a task waits for (buckets in order, then tasks in order).

import { tl } from "../../lib/i18n";

export interface TemplateCard {
  title: string;
  startDay: number;
  dueDay: number;
  priority: number;
  labels: number[];
  checklist: string[];
  notes: string;
  after?: number[];
}

export interface TemplateSpec {
  labels: string[];
  buckets: { name: string; cards: TemplateCard[] }[];
}

const card = (title: string, startDay: number, dueDay: number, extra: Partial<TemplateCard> = {}): TemplateCard => ({ title, startDay, dueDay, priority: 2, labels: [], checklist: [], notes: "", ...extra });

export function builtinTemplates(): { id: string; name: string; spec: TemplateSpec }[] {
  return [
    {
      id: "project",
      name: tl("Projekt"),
      spec: {
        labels: [tl("Planung"), tl("Umsetzung"), tl("Abstimmung"), tl("Risiko"), "", ""],
        buckets: [
          { name: tl("Start"), cards: [card(tl("Ziele und Umfang festlegen"), 0, 3, { labels: [0], priority: 1 }), card(tl("Team und Rollen klären"), 0, 5, { labels: [2] }), card(tl("Kick-off-Termin"), 5, 5, { labels: [2], after: [0, 1] })] },
          { name: tl("Umsetzung"), cards: [card(tl("Arbeitspaket 1"), 7, 20, { labels: [1], after: [2] }), card(tl("Arbeitspaket 2"), 14, 30, { labels: [1], after: [2] }), card(tl("Zwischenstand prüfen"), 21, 21, { labels: [2] })] },
          { name: tl("Abschluss"), cards: [card(tl("Abnahme"), 35, 38, { labels: [2], priority: 1, after: [3, 4] }), card(tl("Rückblick"), 40, 40, { labels: [2], after: [6] })] },
        ],
      },
    },
    {
      id: "event",
      name: tl("Veranstaltung"),
      spec: {
        labels: [tl("Location"), tl("Programm"), tl("Marketing"), tl("Catering"), "", ""],
        buckets: [
          { name: tl("Vorbereitung"), cards: [card(tl("Budget festlegen"), 0, 3, { priority: 1 }), card(tl("Location buchen"), 3, 14, { labels: [0], priority: 1, after: [0] }), card(tl("Programm entwerfen"), 7, 21, { labels: [1] })] },
          { name: tl("Marketing"), cards: [card(tl("Einladung versenden"), 21, 24, { labels: [2], after: [1, 2] }), card(tl("Anmeldungen nachhalten"), 24, 50, { labels: [2], after: [3] })] },
          {
            name: tl("Durchführung"),
            cards: [card(tl("Catering"), 40, 52, { labels: [3], checklist: [tl("Angebote einholen"), tl("Menü wählen"), tl("Teilnehmerzahl melden")] }), card(tl("Veranstaltung"), 56, 56, { priority: 0, after: [1, 5] }), card(tl("Nachbereitung und Dank"), 57, 60, { after: [6] })],
          },
        ],
      },
    },
    {
      id: "onboarding",
      name: tl("Onboarding"),
      spec: {
        labels: [tl("IT"), tl("Personal"), tl("Team"), "", "", ""],
        buckets: [
          { name: tl("Vor dem ersten Tag"), cards: [card(tl("Arbeitsplatz und Laptop"), 0, 5, { labels: [0], checklist: [tl("Laptop bestellen"), tl("Konto anlegen"), tl("Postfach einrichten")] }), card(tl("Vertrag und Unterlagen"), 0, 5, { labels: [1] })] },
          { name: tl("Erste Woche"), cards: [card(tl("Begrüßung im Team"), 7, 7, { labels: [2] }), card(tl("Einführung in die Werkzeuge"), 7, 9, { labels: [0], after: [0] }), card(tl("Paten zuordnen"), 7, 7, { labels: [2] })] },
          { name: tl("Erste Monate"), cards: [card(tl("Feedbackgespräch nach 30 Tagen"), 37, 37, { labels: [1], after: [2] }), card(tl("Ende der Probezeit"), 97, 97, { labels: [1], priority: 1, after: [5] })] },
        ],
      },
    },
  ];
}
