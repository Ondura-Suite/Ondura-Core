// UI logic of Ondura Setup (commands in src-tauri/src/main.rs).
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const win = window.__TAURI__.window.getCurrentWindow();
const $ = (id) => document.getElementById(id);

let info = null;
let installDir = null;

function show(id) {
  for (const s of ["start", "progress", "done", "error"]) $(s).hidden = s !== id;
}

function note(text, warn = false) {
  const el = document.createElement("div");
  el.className = warn ? "note warn" : "note";
  el.textContent = text;
  $("notes").appendChild(el);
}

async function init() {
  info = await invoke("setup_info", { lang: LANG });
  $("ver").textContent = T("Version {0}", info.version);
  $("notes").replaceChildren();
  $("where").textContent = T("Wird installiert in: {0} · Administratorrechte erforderlich", info.installDir);
  const go = $("go");
  go.disabled = false;

  const inst = info.installed;
  $("c-mail").checked = info.components.mail;
  $("c-office").checked = info.components.office;
  $("c-server").checked = info.components.server;
  $("c-desktop").checked = info.components.desktop;
  // Offered on a fresh installation only; an update keeps the user's choice.
  $("c-default").checked = !info.installed;
  if (inst && !inst.perMachine) {
    $("title").textContent = T("Ondura aktualisieren");
    $("subtitle").textContent = T("Version {0} ist nur für Ihr Benutzerkonto installiert. Ondura {1} wird jetzt für alle Benutzer installiert – Konten, E-Mails und Einstellungen bleiben erhalten.", inst.version, info.version);
    $("golabel").textContent = T("Aktualisieren");
  } else if (inst && info.compare < 0) {
    $("title").textContent = T("Ondura aktualisieren");
    $("subtitle").textContent = T("Version {0} ist installiert. Das Update auf {1} übernimmt alle Konten, E-Mails und Einstellungen.", inst.version, info.version);
    $("golabel").textContent = T("Aktualisieren");
  } else if (inst && info.compare === 0) {
    $("title").textContent = T("Ondura ändern");
    $("subtitle").textContent = T("Version {0} ist installiert. Sie können Apps hinzufügen oder entfernen oder Ondura neu installieren – Konten und Daten bleiben erhalten.", inst.version);
    $("golabel").textContent = T("Übernehmen");
  } else if (inst && info.compare > 0) {
    $("title").textContent = T("Neuere Version installiert");
    $("subtitle").textContent = T("Installiert ist Version {0}, dieses Setup enthält {1}.", inst.version, info.version);
    go.disabled = true;
  }
  if (info.running && inst) note(T("Ondura ist gerade geöffnet und wird für das Update kurz beendet."));
  if (!info.supported) note(T("Dieses Setup läuft nur unter Windows."), true), (go.disabled = true);
  else if (!info.hasPayload) note(T("Dieses Setup enthält kein Installationspaket (Entwicklungs-Build)."), true), (go.disabled = true);
  blocked = go.disabled;
  updateChoice();
  show("start");
}

let blocked = false;

function choice() {
  return { mail: $("c-mail").checked, office: $("c-office").checked, server: $("c-server").checked, desktop: $("c-desktop").checked };
}

function updateChoice() {
  const c = choice();
  $("go").disabled = blocked || (!c.mail && !c.office && !c.server);
}

async function run() {
  const updating = !!info.installed;
  $("ptitle").textContent = updating ? T("Ondura wird aktualisiert …") : T("Ondura wird installiert …");
  $("fill").className = "indeterminate";
  $("fill").style.width = "";
  const c = choice();
  let n = 0;
  for (const el of document.querySelectorAll("[data-part]")) {
    el.hidden = !c[el.dataset.part];
    // They come in one after another (setup.css).
    if (!el.hidden) el.style.setProperty("--n", n++);
  }
  $("launch").textContent = c.mail ? T("Ondura Mail öffnen") : T("Ondura öffnen");
  show("progress");
  try {
    installDir = await invoke("install", c);
    // Windows lets the user confirm the default apps only in Settings.
    if ($("c-default").checked) await invoke("open_default_apps").catch(() => {});
    $("dtitle").textContent = updating ? T("Update abgeschlossen!") : T("Alles erledigt!");
    $("dtext").textContent = updating
      ? T("Ondura ist jetzt auf Version {0}. Ihre Konten und E-Mails sind unverändert da.", info.version)
      : c.server || (!c.mail && !c.office)
        ? c.desktop ? T("Ondura ist für alle Benutzer installiert. Die Apps finden Sie im Startmenü und auf dem Desktop.") : T("Ondura ist für alle Benutzer installiert. Die Apps finden Sie im Startmenü.")
      : !c.desktop
        ? c.mail && c.office ? T("Ondura ist für alle Benutzer installiert. Ondura Mail und die Office-Apps finden Sie im Startmenü.") : c.mail ? T("Ondura ist für alle Benutzer installiert. Ondura Mail finden Sie im Startmenü.") : T("Ondura ist für alle Benutzer installiert. Die Office-Apps finden Sie im Startmenü.")
        : c.mail && c.office ? T("Ondura ist für alle Benutzer installiert. Ondura Mail und die Office-Apps finden Sie im Startmenü und auf dem Desktop.") : c.mail ? T("Ondura ist für alle Benutzer installiert. Ondura Mail finden Sie im Startmenü und auf dem Desktop.") : T("Ondura ist für alle Benutzer installiert. Text, Tabellen und Präsentation finden Sie im Startmenü und auf dem Desktop.");
    if ($("c-default").checked && !updating) $("dtext").textContent += " " + T("Bestätigen Sie Ondura in den Windows-Einstellungen als Standard-App.");
    show("done");
  } catch (e) {
    $("emsg").textContent = String(e);
    show("error");
  }
}

listen("setup-progress", ({ payload }) => {
  $("step").textContent = payload.step;
  const fill = $("fill");
  if (payload.fraction == null) {
    fill.className = "indeterminate";
    fill.style.width = "";
  } else {
    fill.className = "";
    fill.style.width = `${Math.round(payload.fraction * 100)}%`;
  }
});

$("go").onclick = run;
$("c-mail").onchange = updateChoice;
$("c-office").onchange = updateChoice;
$("c-server").onchange = updateChoice;
$("retry").onclick = () => init();
$("launch").onclick = async () => {
  try {
    await invoke("launch", { dir: installDir, app: choice().mail ? "mail" : "home" });
  } finally {
    win.close();
  }
};
$("finish").onclick = () => win.close();
$("quit").onclick = () => win.close();
$("close").onclick = () => win.close();
$("min").onclick = () => win.minimize();

init().catch((e) => {
  $("emsg").textContent = String(e);
  show("error");
});
