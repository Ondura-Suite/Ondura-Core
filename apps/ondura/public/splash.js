// Start screen shown while the app loads (logo, app name, running dots). It is plain DOM so it appears before the
// React bundle has been parsed; the app removes it with
// `window.__onduraSplashDone()` as soon as its first data is on screen.
(function () {
  var w = window;
  var hash = (location.hash.replace(/^#\/?/, "").split("/")[0] || w.__ONDURA_APP__ || "home");
  // The small windows of a call (coming in, screen sharing bar) show at once, without a start screen.
  if (hash === "meet-ring" || hash === "meet-share" || hash === "meet-note") return;
  var mailApp = ["mail", "calendar", "contacts", "tasks", "message"].indexOf(hash) >= 0;
  var dark = false;
  var lang = "de";
  try {
    var t = localStorage.getItem("ondura.theme");
    dark = t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    var l = localStorage.getItem("ondura.lang") || (navigator.language || "de").slice(0, 2);
    if (l === "en" || l === "fr") lang = l;
  } catch (e) {}

  // Each app starts with its own logo, name and colours (light, base and deep
  // tone, see src/shell/tones.ts).
  var apps = {
    text: { logo: "text", tones: ["#5696ff", "#3269ec", "#2144c4"], name: { de: "Ondura Text", en: "Ondura Text", fr: "Ondura Texte" } },
    sheets: { logo: "sheets", tones: ["#51d26e", "#00814e", "#005739"], name: { de: "Ondura Tabellen", en: "Ondura Sheets", fr: "Ondura Tableur" } },
    slides: { logo: "slides", tones: ["#ff9040", "#d63312", "#97160f"], name: { de: "Ondura Präsentation", en: "Ondura Slides", fr: "Ondura Présentation" } },
    pdf: { logo: "pdf", tones: ["#fa676e", "#d9203e", "#a6002e"], name: { de: "Ondura PDF", en: "Ondura PDF", fr: "Ondura PDF" } },
    notes: { logo: "notes", tones: ["#d87eed", "#a93dd6", "#751eab"], name: { de: "Ondura Notizen", en: "Ondura Notes", fr: "Ondura Notes" } },
    planner: { logo: "planner", tones: ["#41d5b9", "#00807a", "#005453"], name: { de: "Ondura Planer", en: "Ondura Planner", fr: "Ondura Planificateur" } },
    diagram: { logo: "diagram", tones: ["#8891f0", "#6063d3", "#4641aa"], name: { de: "Ondura Diagramme", en: "Ondura Diagrams", fr: "Ondura Diagrammes" } },
    forms: { logo: "forms", tones: ["#febf32", "#b35800", "#71360d"], name: { de: "Ondura Formulare", en: "Ondura Forms", fr: "Ondura Formulaires" } },
    meet: { logo: "meet", tones: ["#ae87fd", "#854cef", "#5e26c4"], name: { de: "Ondura Meet", en: "Ondura Meet", fr: "Ondura Meet" } },
    sites: { logo: "sites", tones: ["#3aced6", "#007c8f", "#005163"], name: { de: "Ondura Sites", en: "Ondura Sites", fr: "Ondura Sites" } },
    drive: { logo: "drive", tones: ["#29c9fa", "#0075bb", "#004c84"], name: { de: "Ondura Drive", en: "Ondura Drive", fr: "Ondura Drive" } },
    archive: { logo: "archive", tones: ["#d2a06d", "#9e6438", "#724225"], name: { de: "Ondura Archiv", en: "Ondura Archive", fr: "Ondura Archives" } },
  };
  var app = apps[hash] || { logo: mailApp ? "mail" : "ondura", tones: ["#40b1fe", "#3167ed", "#2339c1"], name: { de: mailApp ? "Ondura Mail" : "Ondura", en: mailApp ? "Ondura Mail" : "Ondura", fr: mailApp ? "Ondura Mail" : "Ondura" } };

  var el = document.createElement("div");
  el.id = "ondura-splash";
  if (dark) el.className = "dark";
  el.style.setProperty("--splash-light", app.tones[0]);
  el.style.setProperty("--splash-tint", app.tones[1]);
  el.style.setProperty("--splash-deep", app.tones[2]);
  el.innerHTML =
    '<img src="/' + app.logo + '.svg" alt="">' +
    "<span>" + app.name[lang] + "</span>" +
    '<div class="dots"><i></i><i></i><i></i><i></i><i></i></div>';
  document.body.appendChild(el);

  var done = false;
  w.__onduraSplashDone = function () {
    if (done) return;
    done = true;
    el.classList.add("hide");
    setTimeout(function () { el.remove(); }, 300);
    // The app comes a little closer while the start screen fades.
    var root = document.getElementById("root");
    if (root && root.animate && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      root.animate([{ transform: "scale(.98)" }, { transform: "none" }], { duration: 360, easing: "cubic-bezier(.25, 1, .5, 1)" });
    }
  };
  // Never hide the app behind the splash for long if something goes wrong.
  setTimeout(w.__onduraSplashDone, 20000);
})();
