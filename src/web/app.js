/* Rezepte erfassen — Web-App. Bewusst ohne Framework und ohne Build-Schritt:
   so bleibt das Deployment ein einziges "docker compose up". */

const TOKEN_KEY = "rezepte.token";
const $ = (id) => document.getElementById(id);
const icon = (name) => `<svg class="i" aria-hidden="true"><use href="#i-${name}"/></svg>`;

let token = "";
let pollTimer = null;
let openJobId = null;
/* Lief das geöffnete Rezept noch, als es geöffnet wurde? */
let openJobPending = false;
/* Ungespeicherte Eingaben im Formular? */
let editorDirty = false;
const verwerfenOk = () => !editorDirty || confirm("Deine Änderungen sind noch nicht gespeichert. Verwerfen?");

try {
  token = localStorage.getItem(TOKEN_KEY) || "";
} catch {
  /* Privater Modus: dann eben pro Sitzung neu eingeben. */
}

/* ── API ──────────────────────────────────────────────────────────────────── */

/* Safari nennt jeden Verbindungsabbruch "Load failed". Das hilft niemandem. */
async function send(path, options) {
  try {
    return await fetch(path, options);
  } catch {
    throw new Error(
      "Keine Verbindung zum Server. Bist du im WLAN oder über WireGuard verbunden? Dann bitte noch einmal versuchen.",
    );
  }
}

/* Dateien hochladen: ohne Content-Type, den setzt der Browser samt Trenner. */
async function upload(path, form) {
  const res = await send(path, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function api(path, options = {}) {
  // Content-Type nur setzen, wenn auch wirklich ein Body mitgeht. Fastify weist
  // einen leeren Body mit "application/json" sonst mit HTTP 400 ab - was die
  // Knöpfe "Erneut versuchen" und "Löschen" wirkungslos gemacht hat.
  const headers = { Authorization: `Bearer ${token}`, ...(options.headers || {}) };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  const res = await send(path, { ...options, headers });

  if (res.status === 401) {
    showSetup("Token wurde nicht akzeptiert.");
    throw new Error("Nicht autorisiert");
  }
  if (res.status === 204) return null;

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/* ── Einrichtung ──────────────────────────────────────────────────────────── */

function showSetup(message) {
  $("setup").hidden = false;
  $("capture").hidden = true;
  $("listSection").hidden = true;
  const err = $("setupError");
  err.hidden = !message;
  err.textContent = message || "";
  stopPolling();
}

function showApp() {
  $("setup").hidden = true;
  $("capture").hidden = false;
  $("listSection").hidden = false;
  refresh();
  checkPhotoSupport();
}

/* Fotos und Diktate brauchen Gemini. Fehlt der Key, bleiben die Bereiche weg -
   besser als ein Fehler, der erst nach dem Hochladen kommt. */
async function checkPhotoSupport() {
  try {
    const res = await fetch("/api/health");
    const health = await res.json();
    $("tab-foto").hidden = !health.fotos;
    $("tab-diktat").hidden = !health.fotos;
    $("modes").hidden = !health.fotos;
    $("pdfBtn").hidden = !health.pdf;
    if (health.maxPhotos) maxPhotos = health.maxPhotos;
    // Die Küchen-Ansichten öffnen sich nur über einen Direktlink (#einkauf).
    if (typeof kitchenInit === "function") kitchenInit(health);
  } catch {
    $("modes").hidden = true;
  }
}

for (const tab of document.querySelectorAll("#modes [data-mode]")) {
  tab.addEventListener("click", () => {
    for (const t of document.querySelectorAll("#modes [data-mode]")) {
      const an = t === tab;
      t.setAttribute("aria-selected", String(an));
      $(`mode-${t.dataset.mode}`).hidden = !an;
    }
  });
}

$("saveToken").addEventListener("click", async () => {
  const value = $("tokenInput").value.trim();
  if (!value) return;
  token = value;
  try {
    await api("/api/jobs?limit=1");
    try { localStorage.setItem(TOKEN_KEY, token); } catch { /* egal */ }
    start();
  } catch {
    /* showSetup hat die Meldung bereits gesetzt */
  }
});

$("tokenInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("saveToken").click();
});

$("settingsBtn").addEventListener("click", () => openSettings());

/* ── Einreichen ───────────────────────────────────────────────────────────── */

/* Dieselbe Regel wie auf dem Server: jeder http(s)-Link im Text zählt. */
const linksIn = (text) => [...new Set(text.match(/https?:\/\/[^\s<>"„“”]+/gi) || [])];

/* Das Feld wächst mit, und der Knopf sagt, wie viele Links erkannt wurden. */
function linkFieldChanged() {
  const f = $("urlInput");
  f.style.height = "";
  if (f.value) f.style.height = `${Math.min(f.scrollHeight, 190)}px`;
  const n = linksIn(f.value).length;
  $("submitBtn").textContent = n > 1 ? `${n} Rezepte erstellen` : "Rezept erstellen";
}
$("urlInput").addEventListener("input", () => {
  linkFieldChanged();
  $("submitMsg").hidden = true;
});

async function submitUrl(auto = false) {
  const input = $("urlInput");
  const text = input.value.trim();
  const msg = $("submitMsg");

  if (!text) {
    input.focus();
    return;
  }

  $("submitBtn").disabled = true;
  msg.hidden = false;
  msg.className = "msg";
  msg.textContent = "Wird eingereiht …";

  try {
    const job = await api("/api/jobs", { method: "POST", body: JSON.stringify({ url: text }) });
    input.value = "";
    linkFieldChanged();
    msg.className = "msg ok";
    msg.textContent = auto
      ? "Eingereiht. Du kannst zurück zur App wechseln."
      : job.count > 1
        ? `${job.count} Links eingereiht. Sie werden nacheinander verarbeitet.`
        : "Eingereiht. Das Rezept erscheint gleich unten.";
    // Aus dem Teilen-Menü heraus ist der Bildschirm oft nur kurz zu sehen -
    // die Bestätigung muss auf einen Blick erkennbar sein.
    if (auto) {
      msg.style.fontSize = "18px";
      msg.style.fontWeight = "700";
      msg.scrollIntoView({ block: "center" });
    }
    refresh();
  } catch (err) {
    msg.className = "msg err";
    msg.textContent = err.message;
  } finally {
    $("submitBtn").disabled = false;
  }
}

$("submitBtn").addEventListener("click", () => submitUrl());
$("urlInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    submitUrl();
  }
});

/* navigator.clipboard gibt es nur über https. Im Heimnetz läuft die App über
   http - dort hilft der ältere Einfügen-Befehl: Safari zeigt dann seine Blase
   "Einsetzen". Klappt auch der nicht, sagt die App, wie es von Hand geht. */
$("pasteBtn").addEventListener("click", async () => {
  const f = $("urlInput");
  const msg = $("submitMsg");
  msg.hidden = true;
  // Steht schon ein Link da, kommt der nächste in eine neue Zeile.
  const bisher = f.value.trim();
  const start = bisher ? `${bisher}\n` : "";

  if (navigator.clipboard?.readText) {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (text) {
        f.value = start + text;
        linkFieldChanged();
        return;
      }
    } catch {
      /* Nicht erlaubt - dann von Hand. */
    }
  } else {
    // Ohne await davor: Safari erlaubt beides nur direkt beim Antippen.
    f.value = start;
    f.focus();
    f.setSelectionRange(start.length, start.length);
    let ok = false;
    try { ok = document.execCommand("paste"); } catch { /* dann von Hand */ }
    if (ok && f.value.trim() !== bisher) {
      linkFieldChanged();
      return;
    }
    f.value = bisher;
    linkFieldChanged();
  }
  f.focus();
  msg.className = "msg";
  msg.textContent = "Bitte lange in das Feld tippen und „Einsetzen“ wählen.";
  msg.hidden = false;
});

/* ── Fotos ────────────────────────────────────────────────────────────────── */

/* Die lange Kante, auf die verkleinert wird. Gemini braucht keine 12 Megapixel,
   um eine Buchseite zu lesen - und über die VPN zählt jedes Megabyte. Ein
   iPhone-Foto schrumpft damit von rund 3 MB auf gut 300 kB. */
const MAX_EDGE = 1800;
const JPEG_QUALITY = 0.85;

let photos = [];      // { blob, url, name, pdf }
let maxPhotos = 6;

/* Verkleinert ein Bild im Browser. Schlägt das fehl - etwa weil iOS ein HEIC
   nicht in den Canvas lässt - geht die Originaldatei raus. Lieber ein großer
   Upload als gar keiner. */
async function shrink(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const faktor = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));

    if (faktor === 1 && file.size < 1_500_000) {
      bitmap.close?.();
      return file;
    }

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * faktor);
    canvas.height = Math.round(bitmap.height * faktor);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();

    const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", JPEG_QUALITY));
    if (!blob) return file;
    // Nur übernehmen, wenn es wirklich kleiner wurde.
    return blob.size < file.size ? blob : file;
  } catch {
    return file;
  }
}

function renderThumbs() {
  const box = $("thumbs");
  box.innerHTML = "";
  box.hidden = photos.length === 0;
  $("photoSubmit").disabled = photos.length === 0;
  photos.forEach((foto, i) => {
    const el = document.createElement("div");
    el.className = foto.pdf ? "thumb pdf" : "thumb";

    if (foto.pdf) {
      el.innerHTML = `${icon("pdf")}<span>${escapeHtml(foto.name)}</span>`;
    } else {
      const img = document.createElement("img");
      img.src = foto.url;
      img.alt = `Foto ${i + 1}`;
      el.appendChild(img);
    }

    // Bei mehrseitigen Rezepten zählt die Reihenfolge - also sichtbar machen.
    const nr = document.createElement("span");
    nr.className = "thumb-nr";
    nr.textContent = String(i + 1);
    el.appendChild(nr);

    const del = document.createElement("button");
    del.className = "thumb-del";
    del.type = "button";
    del.title = "Entfernen";
    del.setAttribute("aria-label", `${foto.pdf ? "PDF" : "Foto"} ${i + 1} entfernen`);
    del.innerHTML = icon("x");
    del.addEventListener("click", () => {
      URL.revokeObjectURL(foto.url);
      photos.splice(i, 1);
      renderThumbs();
    });
    el.appendChild(del);

    box.appendChild(el);
  });
}

async function addFiles(fileList) {
  const msg = $("photoMsg");
  const dateien = Array.from(fileList || []);
  if (!dateien.length) return;

  const platz = maxPhotos - photos.length;
  if (platz <= 0) {
    msg.hidden = false;
    msg.className = "msg err";
    msg.textContent = `Mehr als ${maxPhotos} Dateien auf einmal gehen nicht.`;
    return;
  }

  msg.hidden = false;
  msg.className = "msg";
  msg.textContent = "Wird vorbereitet …";

  for (const file of dateien.slice(0, platz)) {
    const pdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    const blob = pdf ? file : await shrink(file);
    photos.push({ blob, pdf, url: URL.createObjectURL(blob), name: file.name || "foto.jpg" });
  }

  if (dateien.length > platz) {
    msg.className = "msg err";
    msg.textContent = `Nur die ersten ${platz} übernommen (Grenze: ${maxPhotos}).`;
  } else {
    msg.hidden = true;
  }
  renderThumbs();
}

$("cameraBtn").addEventListener("click", () => $("cameraInput").click());
$("pickBtn").addEventListener("click", () => $("pickInput").click());
$("pdfBtn").addEventListener("click", () => $("pdfInput").click());

for (const id of ["cameraInput", "pickInput", "pdfInput"]) {
  $(id).addEventListener("change", async (e) => {
    await addFiles(e.target.files);
    // Zurücksetzen, sonst löst dasselbe Bild beim zweiten Mal kein Ereignis aus.
    e.target.value = "";
  });
}

$("photoSubmit").addEventListener("click", async () => {
  if (!photos.length) return;
  const msg = $("photoMsg");
  const btn = $("photoSubmit");

  btn.disabled = true;
  msg.hidden = false;
  msg.className = "msg";
  msg.textContent = "Wird hochgeladen …";

  const form = new FormData();
  photos.forEach((foto, i) => {
    // Der Server vergibt den Dateinamen selbst und nutzt nur die Endung - der
    // Name hier dient bloß dazu, dass eine mitkommt.
    const endung = foto.pdf
      ? /\.pdf$/i.test(foto.name) ? "" : ".pdf"
      : /\.(jpe?g|png|webp|heic|heif|gif)$/i.test(foto.name) ? "" : ".jpg";
    form.append("foto", foto.blob, `${i + 1}-${foto.name}${endung}`);
  });

  try {
    await upload("/api/jobs/foto", form);

    photos.forEach((f) => URL.revokeObjectURL(f.url));
    photos = [];
    renderThumbs();
    msg.className = "msg ok";
    msg.textContent = "Eingereiht. Das Lesen dauert einen Moment.";
    refresh();
  } catch (err) {
    msg.className = "msg err";
    msg.textContent = err.message;
  } finally {
    btn.disabled = photos.length === 0;
  }
});

/* ── Verlauf ──────────────────────────────────────────────────────────────── */

const KIND_ICON = { link: "link", diktat: "mic", foto: "cam" };

/* Wie viele Einträge die Liste zeigt. "Ältere anzeigen" holt mehr. */
let listLimit = 20;
const ZIEL = { notion: "Notion", mealie: "Mealie" };

function relativeTime(iso) {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.round(diff / 60000);
  if (min < 1) return "gerade eben";
  if (min < 60) return `vor ${min} Min.`;
  const std = Math.round(min / 60);
  if (std < 24) return `vor ${std} Std.`;
  return new Date(iso).toLocaleDateString("de-DE", { day: "2-digit", month: "short" });
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

const istStapel = (job) => job.textSource === "Stapel";

function quelle(job) {
  if (job.parentId) return "Foto, aus einem Stapel";
  if (job.kind === "foto") return "Foto";
  if (job.kind === "diktat") return "Diktat";
  if (job.platform) return job.platform;
  try { return new URL(job.url).hostname.replace(/^www\./, ""); } catch { return "Link"; }
}

/* Das eine, was zu diesem Eintrag zu tun ist - das Wichtigste zuerst. */
function jobNote(job) {
  if (job.status === "failed") {
    return job.step?.startsWith("Neuer Versuch") ? job.step.replace("automatisch um ", "") : job.error || "Hat nicht geklappt";
  }
  if (job.status !== "done") return "";
  const fehlt = Object.keys(job.targetErrors || {}).map((z) => ZIEL[z] || z);
  if (fehlt.length) return `Fehlt in ${fehlt.join(" und ")}`;
  if (job.duplicate) return `Hast du schon? ${job.duplicate.name}`;
  if (job.review?.length) return `Bitte prüfen: ${job.review[0]}${job.review.length > 1 ? " …" : ""}`;
  return "";
}

function renderJobs(jobs) {
  const box = $("jobs");
  $("empty").hidden = jobs.length > 0;
  box.innerHTML = "";

  for (const job of jobs) {
    const el = document.createElement("div");
    el.tabIndex = 0;
    el.setAttribute("role", "button");

    const laeuft = job.status === "queued" || job.status === "running";
    const title =
      job.recipeTitle ||
      job.title ||
      (laeuft
        ? "Neues Rezept"
        : job.kind === "foto"
          ? `${job.photos.length} ${job.photos.length === 1 ? "Datei" : "Dateien"}`
          : job.kind === "diktat"
            ? "Diktat"
            : `Link von ${quelle(job)}`);
    const note = jobNote(job);
    el.className = note ? "job attention" : "job";
    el.innerHTML = `
      <span class="tile ${job.kind}">${icon(KIND_ICON[job.kind] || "link")}</span>
      <div class="job-main">
        <div class="job-title">${escapeHtml(title)}</div>
        ${note ? `<div class="job-note">${escapeHtml(note)}</div>` : ""}
        <div class="job-meta">${escapeHtml(
          laeuft
            ? `${quelle(job)} · ${job.step || "Wartet"}`
            : [quelle(job), relativeTime(job.createdAt)].join(" · "),
        )}</div>
        ${job.status === "running" ? `<div class="bar"></div>` : ""}
      </div>
      ${job.status === "failed" || laeuft ? "" : icon("go")}
    `;

    if (job.status === "failed" && !(job.kind === "foto" && job.photosDeleted)) {
      const jetzt = document.createElement("button");
      jetzt.className = "small-btn";
      jetzt.textContent = "Nochmal";
      jetzt.setAttribute("aria-label", `${title}: noch einmal versuchen`);
      jetzt.addEventListener("click", async (e) => {
        e.stopPropagation();
        jetzt.disabled = true;
        try {
          await api(`/api/jobs/${job.id}/retry`, { method: "POST" });
        } catch (err) {
          alert(err.message);
        }
        refresh();
      });
      el.appendChild(jetzt);
    }

    const open = () => {
      openDetail(job.id).catch((err) => {
        // Sonst versandet der Klick wortlos.
        alert(`Details konnten nicht geladen werden: ${err.message}`);
      });
    };
    el.addEventListener("click", open);
    el.addEventListener("keydown", (e) => {
      if (e.target === el && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); open(); }
    });
    box.appendChild(el);
  }
}

$("moreBtn").addEventListener("click", () => {
  listLimit = 200;
  refresh();
});

async function refresh() {
  try {
    // Einer mehr, als gezeigt wird: So ist klar, ob es ältere gibt.
    const alle = await api(`/api/jobs?limit=${Math.min(listLimit + 1, 200)}`);
    const jobs = alle.slice(0, listLimit);
    $("moreBtn").hidden = alle.length <= listLimit;
    renderJobs(jobs);

    // Solange etwas laeuft, haeufiger nachsehen.
    const busy = jobs.some((j) => j.status === "queued" || j.status === "running");
    schedulePoll(busy ? 3000 : 20000);

    // Nur neu öffnen, wenn genau dieses Rezept gerade fertig wurde. Sonst gingen
    // beim Bearbeiten Eingaben verloren, sobald nebenher ein anderes läuft.
    if (openJobId && openJobPending) {
      const current = jobs.find((j) => j.id === openJobId);
      if (current && current.status !== "running" && current.status !== "queued") {
        openDetail(openJobId);
      }
    }
  } catch {
    schedulePoll(15000);
  }
}

function schedulePoll(ms) {
  stopPolling();
  pollTimer = setTimeout(refresh, ms);
}

function stopPolling() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && token) refresh();
  else stopPolling();
});

/* ── Detailansicht ────────────────────────────────────────────────────────── */

function textarea(value, rows = 2) {
  const t = document.createElement("textarea");
  t.value = value ?? "";
  t.rows = rows;
  return t;
}

function input(value, placeholder = "") {
  const i = document.createElement("input");
  i.type = "text";
  i.value = value ?? "";
  i.placeholder = placeholder;
  return i;
}

/* Bilder hinter dem Token: <img src> schickt keine Authorization-Kopfzeile,
   deshalb selbst holen und als Objekt-URL einhängen.

   Der umschließende Link bekommt dieselbe Objekt-URL. Zeigte er weiter auf
   /api/..., käme beim Antippen nur ein 401 als JSON — ein toter Link. */
async function loadProtectedImage(img, anchor, url) {
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return;
    const blob = await res.blob();
    const objektUrl = URL.createObjectURL(blob);
    img.src = objektUrl;
    if (anchor) anchor.href = objektUrl;
    // Nicht nach dem Laden freigeben: Die Adresse wird noch gebraucht, solange
    // die Ansicht offen ist. closeDetail() räumt auf.
    objektUrls.push(objektUrl);
  } catch {
    /* Ohne Vorschau ist die Ansicht immer noch brauchbar. */
  }
}

/* Objekt-URLs der gerade offenen Detailansicht. */
let objektUrls = [];

function releaseObjektUrls() {
  objektUrls.forEach((u) => URL.revokeObjectURL(u));
  objektUrls = [];
}

async function openDetail(id) {
  openJobId = id;
  const job = await api(`/api/jobs/${id}`);
  const box = $("detail");
  // Beim Wechsel auf einen anderen Job die Bilder des vorigen freigeben.
  releaseObjektUrls();
  editorDirty = false;
  box.innerHTML = "";

  const link = $("notionLink");
  link.hidden = !job.notionPageUrl;
  if (job.notionPageUrl) link.href = job.notionPageUrl;
  const mLink = $("mealieLink");
  mLink.hidden = !job.mealieUrl;
  if (job.mealieUrl) mLink.href = job.mealieUrl;

  const head = document.createElement("div");
  const r = job.recipe;
  const laeuft = job.status === "queued" || job.status === "running";
  openJobPending = laeuft;
  head.innerHTML = `
    <h2>${escapeHtml(r?.titel || job.title || (laeuft ? "Neues Rezept" : "Ohne Titel"))}</h2>
    <p class="meta" id="eckdaten">${escapeHtml(eckdaten(job, r))}</p>
    ${job.url ? `<p class="meta small"><a href="${escapeHtml(job.url)}" target="_blank" rel="noopener">Zur Quelle</a></p>` : ""}
    ${job.error ? `<p class="error">${escapeHtml(job.error)}</p>` : ""}
    ${job.status === "failed" && job.step?.startsWith("Neuer Versuch") ? `<p class="muted">${escapeHtml(job.step)}</p>` : ""}
    ${laeuft ? `<p class="muted">${escapeHtml(job.step || "Wartet")}</p>` : ""}
    ${job.aiNotice ? `<p class="muted small">${escapeHtml(job.aiNotice)}</p>` : ""}
  `;
  box.appendChild(head);
  if (job.duplicate) box.appendChild(buildDuplicate(job));
  if (job.review?.length) box.appendChild(buildReview(job));

  if (istStapel(job)) {
    const hinweis = document.createElement("p");
    hinweis.className = "muted";
    hinweis.textContent =
      "Aus diesen Seiten sind mehrere eigenständige Rezepte entstanden. " +
      "Du findest sie im Verlauf als einzelne Einträge.";
    box.appendChild(hinweis);
  }

  if (job.kind === "foto" && job.photosDeleted) {
    const hinweis = document.createElement("p");
    hinweis.className = "muted small";
    hinweis.textContent =
      "Die Fotos wurden nach dem Speichern vom Server gelöscht.";
    box.appendChild(hinweis);
  }

  // Die Vorlage mit anzeigen: Stimmt etwas am Rezept nicht, ist die erste
  // Frage immer, ob das Bild überhaupt lesbar war.
  if (job.kind === "foto" && !job.photosDeleted && job.photos.some((n) => !/\.pdf$/i.test(n))) {
    const galerie = document.createElement("div");
    galerie.className = "thumbs";
    job.photos.forEach((_, i) => {
      const a = document.createElement("a");
      a.className = "thumb";
      a.href = `/api/jobs/${job.id}/fotos/${i}`;
      a.target = "_blank";
      a.rel = "noopener";
      const img = document.createElement("img");
      img.alt = `Foto ${i + 1}`;
      loadProtectedImage(img, a, a.href);
      a.appendChild(img);
      galerie.appendChild(a);
    });
    box.appendChild(galerie);
  }

  if (job.recipe) {
    // Zuerst zum Lesen. Das Formular kommt erst mit "Bearbeiten" oder einem
    // Vorschlag der KI an dieselbe Stelle.
    let inhalt = buildReader(job.recipe);
    const zeige = (neu) => {
      inhalt.replaceWith(neu);
      inhalt = neu;
    };
    // Worauf die naechste Anweisung aufbaut: erst das gespeicherte Rezept,
    // danach der letzte Vorschlag - so laesst er sich schrittweise verfeinern.
    let basis = null;
    const gespeichert = (recipe) => {
      job.recipe = recipe;
      basis = null;
    };
    if (job.status === "done") {
      const reviser = buildReviser(job, () => basis, (vorschlag) => {
        // Der Vorschlag ersetzt nur das Formular - gespeichert ist noch nichts.
        basis = vorschlag;
        zeige(buildEditor({ ...job, recipe: vorschlag }, { vorschlag: true, gespeichert }));
        editorDirty = true;
        offen(true);
        (inhalt.querySelector(".vorschlag") || inhalt).scrollIntoView({ behavior: "smooth", block: "start" });
      });
      reviser.hidden = true;

      const zeile = document.createElement("div");
      zeile.className = "row";
      const bearbeiten = knopf("Bearbeiten", "ghost wide", () => {
        if (bearbeiten.dataset.offen) {
          if (!verwerfenOk()) return;
          editorDirty = false;
          basis = null;
          zeige(buildReader(job.recipe));
          offen(false);
        } else {
          zeige(buildEditor(job, { gespeichert }));
          offen(true);
        }
      });
      const offen = (ja) => {
        bearbeiten.textContent = ja ? "Schließen" : "Bearbeiten";
        if (ja) bearbeiten.dataset.offen = "1";
        else delete bearbeiten.dataset.offen;
      };
      const ki = knopf("Mit KI ändern", "ghost wide", () => {
        reviser.hidden = !reviser.hidden;
        if (!reviser.hidden) reviser.querySelector("textarea").focus();
      });
      zeile.append(bearbeiten, ki);
      box.append(zeile, reviser);
    }
    box.appendChild(inhalt);
  }

  const actions = document.createElement("div");
  actions.className = "actions";

  const actionMsg = document.createElement("p");
  actionMsg.className = "msg err";
  actionMsg.hidden = true;

  /** Knopf, der bei einem Fehler nicht stumm stehenbleibt, sondern ihn anzeigt. */
  function wire(btn, run) {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      actionMsg.hidden = true;
      try {
        await run();
      } catch (err) {
        actionMsg.hidden = false;
        actionMsg.textContent = err.message;
        btn.disabled = false;
      }
    });
  }

  // Ohne Bilder gibt es nichts zu wiederholen - der Server wiese den Versuch
  // ohnehin ab, und ein Knopf, der nur eine Fehlermeldung produziert, hilft
  // niemandem.
  // Steht das Rezept nur in einem der Ziele, gezielt nachtragen - ohne neue
  // KI-Anfrage und ohne das andere Ziel anzufassen.
  const fehlend = Object.entries(job.targetErrors || {});
  if (job.status === "done" && fehlend.length) {
    const hinweis = document.createElement("p");
    hinweis.className = "error";
    hinweis.textContent = fehlend
      .map(([z, g]) => `Nicht in ${ZIEL[z] || z} gespeichert: ${g}`)
      .join("\n");
    // Direkt unter den Titel, nicht unter den Editor - dort sähe ihn niemand.
    head.after(hinweis);

    const nach = document.createElement("button");
    nach.textContent = `In ${fehlend.map(([z]) => ZIEL[z] || z).join(" und ")} nachtragen`;
    nach.className = "primary";
    nach.style.marginTop = "0";
    wire(nach, async () => {
      await api(`/api/jobs/${id}/retry`, { method: "POST" });
      await openDetail(id);
      refresh();
    });
    actions.appendChild(nach);
  }

  if (job.status === "failed" && !(job.kind === "foto" && job.photosDeleted)) {
    const retry = document.createElement("button");
    retry.textContent = "Erneut versuchen";
    retry.className = "primary";
    retry.style.marginTop = "0";
    wire(retry, async () => {
      await api(`/api/jobs/${id}/retry`, { method: "POST" });
      closeDetail();
      refresh();
    });
    actions.appendChild(retry);
  }

  if (job.mealieSlug) actions.appendChild(buildCoverButton(job, actionMsg));

  const del = document.createElement("button");
  del.textContent = "Aus Verlauf löschen";
  del.className = "danger";
  wire(del, async () => {
    const frage =
      istStapel(job)
        ? "Diesen Stapel und die daraus entstandenen Einträge aus dem Verlauf löschen? " +
          "Gespeicherte Rezepte bleiben bestehen."
        : "Diesen Eintrag aus dem Verlauf löschen? Das gespeicherte Rezept bleibt bestehen.";
    if (!confirm(frage)) {
      del.disabled = false;
      return;
    }
    await api(`/api/jobs/${id}`, { method: "DELETE" });
    closeDetail();
    refresh();
  });
  actions.appendChild(del);
  box.appendChild(actions);
  box.appendChild(actionMsg);

  if (job.transcript) {
    const details = document.createElement("details");
    details.className = "transcript";
    const label = job.textSource ? `Ausgangstext (${job.textSource})` : "Ausgangstext";
    details.innerHTML = `<summary>${escapeHtml(label)}</summary><pre>${escapeHtml(job.transcript)}</pre>`;
    box.appendChild(details);
  }

  if ($("overlay").hidden) $("overlay").scrollTop = 0;
  $("overlay").hidden = false;
  document.body.style.overflow = "hidden";
}

function eckdaten(job, r) {
  const portionen = r?.portionen?.replace(/^(\d+)(?=$| \()/, "$1 Portionen");
  return [r?.zeit_text, portionen, quelle(job)].filter(Boolean).join(" · ");
}

/* Portionen mit − und +. Auf Wunsch rechnen die Mengen im Formular mit. */
function buildPortions(r, holeZeilen, holeSchritte) {
  const { zahl, rest } = lesePortionen(r.portionen);
  let aktuell = zahl;
  let geaendert = false;
  const alteEinheit = rest || (zahl === 1 ? "Portion" : "Portionen");

  // Immer von der Ausgangsmenge aus rechnen - sonst schaukelte sich das Runden
  // beim Hin- und Herdrücken auf.
  const merken = (row, menge, anzahl) => {
    row.basis = { menge, anzahl, bei: aktuell };
    row.zuletzt = menge;
  };
  holeZeilen().forEach((row) => merken(row, row.menge.value, row.original.anzahl));

  const box = document.createElement("div");
  box.className = "card portions";
  box.innerHTML = `<div class="stepper"></div><label class="check"><input type="checkbox" checked>Mengen mitrechnen</label>
    <p class="muted small" role="status" hidden></p>`;
  const wert = document.createElement("output");
  const einheit = input(alteEinheit, "Portionen");
  einheit.setAttribute("aria-label", "Portionen, Stück oder anderes");
  const mitte = document.createElement("div");
  mitte.className = "amount";
  mitte.append(wert, einheit);
  const check = box.querySelector(".check");
  const hinweis = box.querySelector("p");
  const zeigen = () => {
    wert.textContent = aktuell === null ? "?" : String(aktuell).replace(".", ",");
    weniger.disabled = aktuell === null || aktuell <= 1;
    check.hidden = zahl === null;
  };

  const setze = (neu) => {
    const mitrechnen = aktuell !== null && zahl !== null && check.firstElementChild.checked;
    for (const row of holeZeilen()) {
      // Neu hinzugekommene Zutat.
      if (!row.basis) merken(row, row.menge.value, undefined);
      // Von Hand geändert: Das ist die neue Ausgangsmenge.
      if (row.menge.value !== row.zuletzt) merken(row, row.menge.value, undefined);
      if (!mitrechnen) {
        aktuell = neu;
        merken(row, row.menge.value, row.original.anzahl);
        continue;
      }
      const f = neu / row.basis.bei;
      const alt = row.menge.value;
      const menge = skaliereMenge(row.basis.menge, f);
      const anzahl = row.basis.anzahl ? rundeMenge(row.basis.anzahl * f, row.original.einheit || "") : row.basis.anzahl;
      const passt = alt === (row.original.menge || "");
      row.menge.value = menge;
      row.zuletzt = menge;
      // Die Zerlegung geht mit, solange sie zur Menge gehört.
      if (passt) row.original = { ...row.original, menge, anzahl };
    }
    aktuell = neu;
    geaendert = true;
    editorDirty = true;
    const nr = mitrechnen ? schritteMitMengen(holeSchritte()) : [];
    hinweis.hidden = !nr.length;
    hinweis.textContent = `In ${nr.length === 1 ? "Schritt" : "den Schritten"} ${nr.join(", ")} stehen Mengen im Text. Bitte dort selbst anpassen.`;
    zeigen();
  };

  const weniger = knopf("−", "", () => setze(Math.max(1, Math.ceil(aktuell) - 1)));
  const mehr = knopf("+", "", () => setze(aktuell === null ? 4 : Math.floor(aktuell) + 1));
  weniger.setAttribute("aria-label", "Weniger Portionen");
  mehr.setAttribute("aria-label", "Mehr Portionen");
  wert.setAttribute("aria-live", "polite");
  box.querySelector(".stepper").append(weniger, mitte, mehr);
  zeigen();
  return {
    box,
    /* Unverändert bleibt der Text samt "(geschätzt)", wie er war. */
    text: () => {
      const e = einheit.value.trim();
      if (aktuell === null || (!geaendert && e === alteEinheit)) return r.portionen ?? undefined;
      return [String(aktuell).replace(".", ","), /^portion(en)?$/i.test(e) ? "" : e].filter(Boolean).join(" ");
    },
  };
}

function knopf(text, klasse, onClick) {
  const b = document.createElement("button");
  b.className = klasse;
  b.textContent = text;
  b.addEventListener("click", onClick);
  return b;
}

/* Das Rezept zum Lesen. */
function buildReader(r) {
  const box = document.createElement("div");
  const zutaten = (r.zutaten || [])
    .map(
      (g) => `${r.zutaten.length > 1 ? `<h4>${escapeHtml(g.gruppe)}</h4>` : ""}
        <ul class="lines">${g.eintraege
          .map((e) => `<li><b>${escapeHtml(e.menge || "")}</b><span>${escapeHtml(e.zutat)}</span></li>`)
          .join("")}</ul>`,
    )
    .join("");
  box.innerHTML = `
    <section class="card"><h3>Zutaten</h3>${zutaten}</section>
    <section class="card"><h3>Zubereitung</h3><ol class="steps">${(r.schritte || [])
      .map((s) => `<li>${escapeHtml(s)}</li>`)
      .join("")}</ol></section>
    ${r.pro_tipp ? `<section class="card tip"><h3>Tipp</h3>${escapeHtml(r.pro_tipp)}</section>` : ""}`;
  return box;
}

/* Hinweise zum Prüfen. "Passt so" räumt sie weg, Speichern auch. */
function buildReview(job) {
  const box = document.createElement("section");
  box.className = "card notice";
  box.innerHTML = `<h3>Bitte prüfen</h3><ul>${job.review
    .map((t) => `<li>${escapeHtml(t)}</li>`)
    .join("")}</ul>`;
  const ok = knopf("Passt so", "ghost wide-btn", async () => {
    ok.disabled = true;
    try {
      await api(`/api/jobs/${job.id}/checked`, { method: "POST" });
      box.remove();
      refresh();
    } catch (err) {
      ok.disabled = false;
      alert(err.message);
    }
  });
  box.appendChild(ok);
  return box;
}

/* Ein sehr ähnliches Rezept steht schon in Mealie. Beide sind gespeichert -
   hier fällt die Entscheidung, welches bleibt. */
function buildDuplicate(job) {
  const box = document.createElement("section");
  box.className = "card notice";
  box.innerHTML = `<h3>Hast du schon?</h3>
    <p>In Mealie gibt es bereits <a href="${escapeHtml(job.duplicate.url)}" target="_blank" rel="noopener">${escapeHtml(
      job.duplicate.name,
    )}</a>. Zurzeit stehen beide dort.</p>`;
  const msg = document.createElement("p");
  msg.className = "msg err";
  msg.hidden = true;
  const stapel = document.createElement("div");
  stapel.className = "stack";

  const waehle = (text, aktion, frage) =>
    knopf(text, "ghost", async () => {
      if (frage && !confirm(frage)) return;
      const alle = [...stapel.querySelectorAll("button")];
      alle.forEach((b) => (b.disabled = true));
      msg.hidden = true;
      try {
        await api(`/api/jobs/${job.id}/duplicate`, { method: "POST", body: JSON.stringify({ aktion }) });
        if (aktion === "verwerfen") closeDetail();
        else await openDetail(job.id);
        refresh();
      } catch (err) {
        msg.hidden = false;
        msg.textContent = err.message;
        alle.forEach((b) => (b.disabled = false));
      }
    });
  stapel.append(
    waehle("Beide behalten", "behalten"),
    waehle(
      "Altes durch dieses ersetzen",
      "ersetzen",
      `Zutaten, Schritte und Bild von „${job.duplicate.name}“ werden überschrieben. Bewertung und Wochenplan bleiben. Fortfahren?`,
    ),
    waehle("Dieses verwerfen", "verwerfen", "Das neu erfasste Rezept wird aus Mealie und dem Verlauf gelöscht. Fortfahren?"),
  );
  box.append(stapel, msg);
  return box;
}

/* Nach dem Kochen: das eigene Foto als Titelbild in Mealie. */
function buildCoverButton(job, msg) {
  const datei = document.createElement("input");
  datei.type = "file";
  datei.accept = "image/*";
  const btn = knopf("Eigenes Foto als Titelbild", "ghost", () => datei.click());
  datei.addEventListener("change", async () => {
    const file = datei.files?.[0];
    datei.value = "";
    if (!file) return;
    btn.disabled = true;
    btn.textContent = "Wird hochgeladen …";
    msg.hidden = true;
    try {
      const blob = await shrink(file);
      const form = new FormData();
      // Verkleinert ist es immer JPEG - unabhängig vom ursprünglichen Namen.
      form.append("foto", blob, blob === file ? file.name || "foto.jpg" : "foto.jpg");
      await upload(`/api/jobs/${job.id}/cover`, form);
      msg.className = "msg ok";
      msg.textContent = "Dein Foto ist jetzt das Titelbild in Mealie.";
    } catch (err) {
      msg.className = "msg err";
      msg.textContent = err.message;
    } finally {
      msg.hidden = false;
      btn.disabled = false;
      btn.textContent = "Eigenes Foto als Titelbild";
    }
  });
  return btn;
}

/**
 * "Mit KI überarbeiten": Anweisung tippen oder per Tastatur-Mikrofon sprechen,
 * die KI liefert einen Vorschlag. Der erscheint im Editor - gespeichert wird
 * erst dort.
 */
function buildReviser(job, getBasis, onVorschlag) {
  const box = document.createElement("section");
  box.className = "card";
  box.innerHTML = `<h3>Was soll sich ändern?</h3>`;

  const ta = textarea("", 2);
  ta.placeholder = "Zum Beispiel ohne Sahne und für 2 statt 4 Personen";
  ta.maxLength = 2000;

  const los = document.createElement("button");
  los.className = "primary";
  los.textContent = "Vorschlag holen";

  const msg = document.createElement("p");
  msg.className = "msg";
  msg.hidden = true;

  los.addEventListener("click", async () => {
    const anweisung = ta.value.trim();
    if (!anweisung) {
      ta.focus();
      return;
    }
    los.disabled = true;
    msg.hidden = false;
    msg.className = "msg";
    msg.textContent = "Die KI überarbeitet das Rezept …";
    try {
      const res = await api(`/api/jobs/${job.id}/revise`, {
        method: "POST",
        body: JSON.stringify({ anweisung, recipe: getBasis() || undefined }),
      });
      msg.hidden = true;
      onVorschlag(res.recipe);
    } catch (err) {
      msg.className = "msg err";
      msg.textContent = err.message;
    } finally {
      los.disabled = false;
    }
  });

  box.append(field(ta), los, msg);
  return box;
}

/** Editierbares Rezept-Formular. Speichern schreibt Mealie (und Notion) neu. */
function buildEditor(job, { vorschlag = false, gespeichert = () => {} } = {}) {
  const r = job.recipe;
  const wrap = document.createElement("div");
  wrap.className = "editor";
  wrap.addEventListener("input", () => (editorDirty = true));
  const xKnopf = (name, onClick) => {
    const b = knopf("", "icon-btn", () => {
      editorDirty = true;
      onClick();
    });
    b.innerHTML = icon("x");
    b.setAttribute("aria-label", name);
    return b;
  };

  if (vorschlag) {
    const hinweis = document.createElement("p");
    hinweis.className = "msg vorschlag";
    hinweis.textContent =
      "Vorschlag der KI – noch nicht gespeichert. Prüfen, bei Bedarf anpassen, " +
      "dann speichern. Verwerfen: Fenster schließen.";
    wrap.appendChild(hinweis);
  }

  const titleRow = document.createElement("div");
  titleRow.className = "field row";
  const emojiEl = input(r.emoji);
  emojiEl.style.flex = "0 0 62px";
  emojiEl.style.textAlign = "center";
  const titelEl = input(r.titel);
  titleRow.append(emojiEl, titelEl);
  wrap.append(sectionLabel("Titel"), titleRow);

  const zeitEl = input(r.zeit_text, "ca. 30 Minuten");
  wrap.append(sectionLabel("Zubereitungszeit"), field(zeitEl));

  const tagsEl = input((r.tags || []).join(", "), "Schnell, Vegetarisch");
  wrap.append(sectionLabel("Tags (mit Komma getrennt)"), field(tagsEl));

  const kuecheEl = input(r.kueche || "", "Italienisch");
  const schwerEl = document.createElement("select");
  for (const w of [...new Set(["", "Leicht", "Mittel", "Schwer", r.schwierigkeit || ""])]) {
    const o = document.createElement("option");
    o.value = w;
    o.textContent = w || "Keine Angabe";
    o.selected = w === (r.schwierigkeit || "");
    schwerEl.appendChild(o);
  }
  const paar = document.createElement("div");
  paar.className = "row two";
  for (const [titel, feldEl] of [["Küche", kuecheEl], ["Schwierigkeit", schwerEl]]) {
    const d = document.createElement("div");
    feldEl.setAttribute("aria-label", titel);
    d.append(sectionLabel(titel), feldEl);
    paar.appendChild(d);
  }
  wrap.appendChild(paar);

  const portionenPlatz = document.createElement("div");
  wrap.append(sectionLabel("Portionen"), portionenPlatz);

  wrap.append(sectionLabel("Zutaten"));
  const ingBox = document.createElement("div");
  const groupEls = [];
  const alleZeilen = () => groupEls.flatMap((g) => g.rows);

  const neueGruppe = (gruppe) => {
    const g = document.createElement("div");
    g.className = "ing-group";
    const kopf = document.createElement("div");
    kopf.className = "ing";
    const name = input(gruppe.gruppe, "Name der Gruppe");
    name.style.fontWeight = "600";
    const eintrag = { name, rows: [] };
    kopf.append(
      name,
      xKnopf(`Gruppe ${gruppe.gruppe || ""} löschen`, () => {
        if (eintrag.rows.some((z) => z.zutat.value.trim()) && !confirm("Die Gruppe mit allen Zutaten darin löschen?")) return;
        groupEls.splice(groupEls.indexOf(eintrag), 1);
        g.remove();
      }),
    );
    const zeilen = document.createElement("div");
    const neueZeile = (e) => {
      const row = document.createElement("div");
      row.className = "ing";
      const menge = input(e.menge || "", "Menge");
      const zutat = input(e.zutat || "", "Zutat");
      // Das Original merken: Bleibt die Zeile unverändert, geht ihre Zerlegung
      // (Zahl, Einheit, Lebensmittel) unverändert mit.
      const z = { menge, zutat, original: e, name: `${e.menge || ""} ${e.zutat || ""}`.trim() };
      row.append(
        menge,
        zutat,
        xKnopf(`${e.zutat || "Zutat"} löschen`, () => {
          eintrag.rows.splice(eintrag.rows.indexOf(z), 1);
          row.remove();
        }),
      );
      zeilen.appendChild(row);
      eintrag.rows.push(z);
      return z;
    };
    gruppe.eintraege.forEach(neueZeile);
    g.append(kopf, zeilen, knopf("+ Zutat", "add", () => neueZeile({}).menge.focus()));
    ingBox.appendChild(g);
    groupEls.push(eintrag);
    return eintrag;
  };
  (r.zutaten || []).forEach(neueGruppe);
  wrap.append(
    ingBox,
    knopf("+ Gruppe, zum Beispiel „Für die Soße“", "add", () => neueGruppe({ gruppe: "", eintraege: [{}] }).name.focus()),
  );

  wrap.append(sectionLabel("Zubereitung"));
  const stepBox = document.createElement("div");
  let steps = [];
  const nummerieren = () =>
    steps.forEach((s, i) => {
      s.no.textContent = `${i + 1}.`;
      s.hoch.disabled = i === 0;
      stepBox.appendChild(s.row);
    });
  // `zutaten` wandert mit dem Schritt mit - sonst zeigte der Kochmodus nach
  // dem Verschieben die Zutaten des Nachbarn.
  const neuerSchritt = (text, zutaten) => {
    const row = document.createElement("div");
    row.className = "step";
    const no = document.createElement("div");
    no.className = "step-no";
    const ta = textarea(text, 3);
    ta.setAttribute("aria-label", "Schritt");
    const s = { row, no, ta, zutaten };
    s.hoch = knopf("", "icon-btn", () => {
      const i = steps.indexOf(s);
      steps.splice(i, 1);
      steps.splice(i - 1, 0, s);
      editorDirty = true;
      nummerieren();
    });
    s.hoch.innerHTML = icon("up");
    s.hoch.setAttribute("aria-label", "Schritt nach oben");
    const weg = xKnopf("Schritt löschen", () => {
      steps = steps.filter((x) => x !== s);
      row.remove();
      nummerieren();
    });
    const rand = document.createElement("div");
    rand.append(s.hoch, weg);
    row.append(no, ta, rand);
    steps.push(s);
    nummerieren();
    return s;
  };
  (r.schritte || []).forEach((t, i) => neuerSchritt(t, r.schritte_zutaten?.[i] || []));
  wrap.append(stepBox, knopf("+ Schritt", "add", () => neuerSchritt("", null).ta.focus()));

  const portionen = buildPortions(r, alleZeilen, () => steps.map((s) => s.ta.value));
  portionenPlatz.replaceWith(portionen.box);

  const tippEl = textarea(r.pro_tipp || "", 3);
  wrap.append(sectionLabel("Pro-Tipp"), field(tippEl));

  const save = document.createElement("button");
  save.className = "primary save";
  save.textContent = vorschlag
    ? "Vorschlag speichern"
    : job.notionPageUrl || job.mealieUrl
      ? "Speichern & aktualisieren"
      : "Speichern";
  const msg = document.createElement("p");
  msg.className = "msg";
  msg.hidden = true;

  save.addEventListener("click", async () => {
    const zeilen = alleZeilen().filter((z) => z.zutat.value.trim());
    const schritte = steps.filter((s) => s.ta.value.trim());
    const fehlt = !titelEl.value.trim()
      ? "Bitte gib einen Titel ein."
      : !zeilen.length
        ? "Es braucht mindestens eine Zutat."
        : !schritte.length
          ? "Es braucht mindestens einen Schritt."
          : "";
    if (fehlt) {
      msg.hidden = false;
      msg.className = "msg err";
      msg.textContent = fehlt;
      return;
    }
    save.disabled = true;
    msg.hidden = false;
    msg.className = "msg";
    msg.textContent = "Wird gespeichert …";

    // Doppelte Zutaten stehen bei den Schritten mit Menge ("450 g Wasser") -
    // nach dem Umrechnen heißen sie anders.
    const umbenannt = new Map(
      zeilen.flatMap((row) => {
        const zutat = row.zutat.value.trim();
        return [
          [row.name, `${row.menge.value.trim()} ${zutat}`.trim()],
          [row.original.zutat, zutat],
          [row.original.lebensmittel, row.original.zutat === zutat ? row.original.lebensmittel : zutat],
        ].filter(([alt]) => alt);
      }),
    );
    // Ein neuer Schritt bekommt die Zutaten, die in seinem Text vorkommen.
    const imText = (text) =>
      zeilen
        .map((z) => z.zutat.value.trim())
        .filter((n) => text.toLowerCase().includes(n.split(/[,(]/)[0].trim().toLowerCase()));

    const payload = {
      // Alles, was der Editor nicht anzeigt (Schwierigkeit, Grundzutaten …),
      // unverändert mitschicken. Vorher fiel es bei jeder Korrektur still weg.
      ...r,
      emoji: emojiEl.value.trim() || "🍽️",
      titel: titelEl.value.trim(),
      tags: tagsEl.value.split(",").map((t) => t.trim()).filter(Boolean),
      zeit_text: zeitEl.value.trim(),
      zeit_minuten: zeitEl.value.trim() === r.zeit_text ? r.zeit_minuten ?? undefined : undefined,
      zutaten: groupEls
        .map((g) => ({
          gruppe: g.name.value.trim() || "Zutaten",
          eintraege: g.rows
            .filter((row) => row.zutat.value.trim())
            .map((row) => {
              const menge = row.menge.value.trim();
              const zutat = row.zutat.value.trim();
              const o = row.original || {};
              if (menge === (o.menge || "") && zutat === o.zutat) return { ...o, menge: menge || undefined, zutat };
              // Nur die Menge geändert: Das Lebensmittel stimmt weiterhin.
              const teile = zerlegeZutat(menge, zutat);
              if (teile.lebensmittel && zutat === o.zutat && o.lebensmittel) teile.lebensmittel = o.lebensmittel;
              return { menge: menge || undefined, zutat, ...teile };
            }),
        }))
        .filter((g) => g.eintraege.length),
      schritte: schritte.map((s) => s.ta.value.trim()),
      pro_tipp: tippEl.value.trim(),
      portionen: portionen.text(),
      schritte_zutaten: r.schritte_zutaten
        ? schritte.map((s) => (s.zutaten ?? imText(s.ta.value)).map((n) => umbenannt.get(n) ?? n))
        : undefined,
      kueche: kuecheEl.value.trim() || undefined,
      schwierigkeit: schwerEl.value || undefined,
    };

    try {
      const res = await api(`/api/jobs/${job.id}/recipe`, {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      const fehler = Object.entries(res.errors || {});
      $("eckdaten").textContent = eckdaten(job, payload);
      $("detail").querySelector("h2").textContent = payload.titel;
      editorDirty = false;
      gespeichert(payload);
      msg.className = fehler.length ? "msg err" : "msg ok";
      msg.textContent = fehler.length
        ? `Gespeichert, aber nicht überall: ${fehler.map(([z, g]) => `${ZIEL[z] || z}: ${g}`).join(" · ")}`
        : res.updated
          ? "Gespeichert und aktualisiert."
          : "Gespeichert.";
      if (res.pageUrl) {
        $("notionLink").href = res.pageUrl;
        $("notionLink").hidden = false;
      }
      if (res.mealieUrl) {
        $("mealieLink").href = res.mealieUrl;
        $("mealieLink").hidden = false;
      }
      document.querySelectorAll("#detail .notice h3").forEach((h) => {
        if (h.textContent === "Bitte prüfen") h.parentElement.remove();
      });
      refresh();
    } catch (err) {
      msg.className = "msg err";
      msg.textContent = err.message;
    } finally {
      save.disabled = false;
    }
  });

  wrap.append(save, msg);
  return wrap;
}

function sectionLabel(text) {
  const h = document.createElement("h3");
  h.textContent = text;
  return h;
}

function field(el) {
  const d = document.createElement("div");
  d.className = "field";
  d.appendChild(el);
  return d;
}

function closeDetail() {
  editorDirty = false;
  releaseObjektUrls();
  // Eine per Link geöffnete Küchen-Ansicht (#einkauf) soll beim Neuladen
  // nicht wieder aufgehen.
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  $("overlay").hidden = true;
  document.body.style.overflow = "";
  openJobId = null;
}

$("closeDetail").addEventListener("click", () => verwerfenOk() && closeDetail());
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("overlay").hidden && verwerfenOk()) closeDetail();
});

/* ── Einstellungen ────────────────────────────────────────────────────────── */

const LOOK_KEY = "rezepte.look";
const VORSCHLAEGE = [
  "Immer für 4 Personen",
  "Heißluft statt Ober-/Unterhitze",
  "Auch Zeiten für den Airfryer",
  "Schweinefleisch ersetzen",
];

function buildLook() {
  const box = document.createElement("section");
  box.className = "card";
  box.innerHTML = `<h3>Darstellung</h3><div class="seg" style="margin:10px 0 0"></div>`;
  const seg = box.querySelector(".seg");
  let look = "";
  try { look = localStorage.getItem(LOOK_KEY) || ""; } catch { /* egal */ }
  for (const [wert, text] of [["", "Automatisch"], ["light", "Hell"], ["dark", "Dunkel"]]) {
    const b = knopf(text, "", () => {
      if (wert) document.documentElement.dataset.theme = wert;
      else delete document.documentElement.dataset.theme;
      try { localStorage.setItem(LOOK_KEY, wert); } catch { /* egal */ }
      for (const x of seg.children) x.setAttribute("aria-pressed", String(x === b));
    });
    b.setAttribute("aria-pressed", String(wert === look));
    seg.appendChild(b);
  }
  return box;
}

/* Vorlieben: Was in der Liste steht, gilt. Antippen zum Ändern, × nimmt es
   heraus. Jede Änderung wird sofort gespeichert und gilt ab dem nächsten Rezept. */
function buildPreferences(gespeichert) {
  const items = gespeichert.filter((i) => i.aktiv);
  // Früher ließen sich Einträge abschalten. Die stehen jetzt bei den Vorschlägen.
  const vorschlaege = [
    ...new Set([...VORSCHLAEGE, ...gespeichert.filter((i) => !i.aktiv).map((i) => i.text)]),
  ];
  const box = document.createElement("section");
  box.className = "card";
  box.innerHTML = `<h3>Meine Vorlieben</h3>
    <p class="muted small" style="margin:4px 0 14px">Gelten für jedes neue Rezept. Was dafür geändert wurde, steht dabei.</p>
    <div></div>`;
  const liste = box.querySelector("div");
  const msg = document.createElement("p");
  msg.className = "msg";
  msg.setAttribute("role", "status");
  msg.hidden = true;

  // Nacheinander speichern: Bei schnellen Änderungen gewinnt so immer die letzte.
  let kette = Promise.resolve();
  const sichern = () => {
    const stand = items.filter((i) => i.text.trim().length >= 2).map((i) => ({ ...i }));
    kette = kette.then(async () => {
      msg.hidden = false;
      try {
        await api("/api/preferences", { method: "PUT", body: JSON.stringify({ items: stand }) });
        msg.className = "msg ok";
        msg.textContent = "Gespeichert.";
      } catch (err) {
        msg.className = "msg err";
        msg.textContent = err.message;
      }
    });
  };

  const chips = document.createElement("div");
  chips.className = "chips";
  const zeichne = () => {
    liste.innerHTML = "";
    items.forEach((item, i) => {
      const row = document.createElement("div");
      row.className = "pref";
      const text = input(item.text, "Zum Beispiel wenig Zucker");
      text.maxLength = 200;
      text.setAttribute("aria-label", "Vorliebe");
      text.addEventListener("change", () => {
        item.text = text.value.trim();
        sichern();
      });
      text.addEventListener("keydown", (e) => e.key === "Enter" && text.blur());
      const weg = knopf("", "icon-btn", () => {
        items.splice(i, 1);
        zeichne();
        sichern();
      });
      weg.innerHTML = icon("x");
      weg.setAttribute("aria-label", `${item.text || "Neue Vorliebe"} entfernen`);
      row.append(text, weg);
      liste.appendChild(row);
    });
    chips.innerHTML = "";
    for (const v of vorschlaege.filter((t) => !items.some((i) => i.text === t))) {
      chips.appendChild(
        knopf(`+ ${v}`, "", () => {
          items.push({ text: v, aktiv: true });
          zeichne();
          sichern();
        }),
      );
    }
  };
  zeichne();

  const neu = knopf("Vorliebe hinzufügen", "ghost wide-btn", () => {
    items.push({ text: "", aktiv: true });
    zeichne();
    liste.lastElementChild.querySelector("input[type=text]").focus();
  });
  neu.style.marginTop = "4px";
  box.append(neu, chips, msg);
  return box;
}

async function openSettings() {
  editorDirty = false;
  releaseObjektUrls();
  openJobId = null;
  $("notionLink").hidden = true;
  $("mealieLink").hidden = true;
  const box = $("detail");
  box.innerHTML = "<h2>Einstellungen</h2>";
  box.appendChild(buildLook());

  if (token) {
    const platz = document.createElement("div");
    box.appendChild(platz);
    api("/api/preferences")
      .then(({ items }) => platz.replaceWith(buildPreferences(items)))
      .catch((err) => {
        platz.className = "error";
        platz.textContent = `Vorlieben nicht geladen: ${err.message}`;
      });
  }

  const zugang = document.createElement("section");
  zugang.className = "card";
  zugang.innerHTML = `<h3>Zugang</h3><div class="stack" style="margin-top:10px">
    <a class="ghost" href="/setup">Teilen-Menü einrichten</a></div>`;
  zugang.querySelector(".stack").appendChild(
    knopf("Zugriffs-Token ändern", "ghost", () => {
      closeDetail();
      $("tokenInput").value = token;
      showSetup("");
    }),
  );
  box.appendChild(zugang);
  $("overlay").hidden = false;
  $("overlay").scrollTop = 0;
  document.body.style.overflow = "hidden";
}

/* ── Start ────────────────────────────────────────────────────────────────── */

/* Aus dem Kurzbefehl heraus kommt der Link als ?url=… herein.
   Ist das Token schon hinterlegt, wird er sofort abgeschickt - dann besteht der
   Kurzbefehl aus einer einzigen Aktion und es gibt nichts falsch zu machen. */
/* Alles nach "?url=" nehmen, nicht nur bis zum ersten "&".
   Der Kurzbefehl haengt die geteilte Adresse unveraendert an. Enthaelt sie
   selbst Parameter (TikTok: "?is_from_webapp=1&sender_device=pc"), wuerde
   URLSearchParams beim "&" abschneiden und den Rest als eigene Parameter lesen. */
function sharedUrlFromQuery(search) {
  const marker = search.indexOf("url=");
  if (marker === -1) return "";
  const raw = search.slice(marker + 4);
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    // Ein einzelnes "%" im Link laesst decodeURIComponent scheitern - dann
    // eben unveraendert, das ist immer noch besser als gar nichts.
    return raw;
  }
}

const shared = sharedUrlFromQuery(location.search);
if (shared) {
  $("urlInput").value = shared;
  linkFieldChanged();
  // Parameter aus der Adresszeile nehmen, sonst wird beim Neuladen erneut gesendet.
  history.replaceState(null, "", location.pathname);
}

function start() {
  showApp();
  if (shared) submitUrl(true);
}

/* ── Nach einem Update neu laden ──────────────────────────────────────────── */

/* iOS holt die App vom Home-Bildschirm oft nur aus dem Speicher zurück, statt
   sie neu zu laden - mit dem alten Programmcode. Beim Zurückkehren deshalb die
   Fassung beim Server erfragen und bei einem Unterschied einmal neu laden. */
const WEB_VERSION = document.querySelector('meta[name="web-version"]')?.content || "";
const RELOAD_KEY = "rezepte.reloadedFor";
let versionCheckAt = 0;

async function checkForUpdate() {
  if (!WEB_VERSION || Date.now() - versionCheckAt < 30_000) return;
  versionCheckAt = Date.now();
  try {
    const res = await fetch("/api/version", { cache: "no-store" });
    const { webVersion } = await res.json();
    if (!webVersion || webVersion === WEB_VERSION) return;
    // Nie zweimal für dieselbe Fassung: Liefert irgendein Zwischenspeicher
    // trotzdem die alte Seite, soll die App nicht endlos neu laden.
    let schon = "";
    try { schon = sessionStorage.getItem(RELOAD_KEY) || ""; } catch { /* egal */ }
    if (schon === webVersion) return;
    try { sessionStorage.setItem(RELOAD_KEY, webVersion); } catch { /* egal */ }
    location.reload();
  } catch {
    /* Offline oder Server neu gestartet - beim nächsten Mal wieder. */
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") checkForUpdate();
});
// Aus dem Zwischenspeicher des Browsers zurückgeholt (Zurück-Taste, iOS).
window.addEventListener("pageshow", (e) => {
  if (e.persisted) checkForUpdate();
});

if (token) {
  api("/api/jobs?limit=1").then(start).catch(() => {});
} else {
  showSetup(
    shared ? "Token eingeben — danach wird der geteilte Link direkt erfasst." : "",
  );
}
