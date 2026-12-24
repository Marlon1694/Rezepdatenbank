import Fastify, { type FastifyReply } from "fastify";
import fastifyStatic from "@fastify/static";
import fastifyMultipart from "@fastify/multipart";
import { createReadStream, readFileSync } from "node:fs";
import { webVersion, versionedIndex } from "./webVersion.ts";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { getConfig } from "./config.ts";
import {
  createJob,
  createPhotoJob,
  createDictationJob,
  createAudioDraft,
  queuePhotoJob,
  getJob,
  listJobs,
  deleteJob,
  updateJob,
  childrenOf,
  recordApproval,
  approvalsOverlapping,
} from "./jobs/store.ts";
import {
  checkAudio,
  checkPhoto,
  savePhoto,
  removePhotos,
  photoPaths,
  photoOwner,
  uploadsSize,
} from "./jobs/uploads.ts";
import { mimeForFile } from "./lib/images.ts";
import { startWorker, nudgeWorker } from "./jobs/worker.ts";
import { republish } from "./jobs/republish.ts";
import { activeTargets, type Target } from "./targets.ts";
import { mealieEnabled, mealieSelf } from "./mealie/client.ts";
import {
  shoppingPreview,
  approveShopping,
  suggestPlan,
  alternative,
  applyPlan,
  cookSuggestions,
  today,
  ENTRY_TYPES,
  type EntryType,
} from "./mealie/kitchen.ts";
import { addDays } from "./mealie/planner.ts";
import { getDataSourceSchema } from "./notion/client.ts";
import { loadMapping } from "./jobs/mapping.ts";
import { reviseRecipe } from "./llm/revise.ts";
import { RecipeSchema } from "./llm/recipeSchema.ts";
import * as ytdlp from "./extract/ytdlp.ts";
import { detectPlatform } from "./extract/index.ts";
import { coverImageBlocker } from "./llm/image.ts";
import { cleanUrl, extractUrls, isValidUrl } from "./lib/url.ts";
import { isPdfName, looksLikePdf, pdfSupported } from "./extract/pdf.ts";
import { discardNew, replaceExisting } from "./jobs/duplicate.ts";
import { uploadImage } from "./mealie/recipes.ts";
import {
  loadPreferences,
  savePreferences,
  PreferencesSchema,
  MAX_PREFERENCES,
} from "./preferences.ts";

const here = dirname(fileURLToPath(import.meta.url));

/** So viele Links nimmt die App auf einmal an - sie laufen ohnehin nacheinander. */
const MAX_LINKS = 50;

/** Fehler mit eigenem HTTP-Status, damit die Upload-Schleife sauber aussteigt. */
class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Vergleich in konstanter Zeit, damit das Token nicht erraten werden kann. */
function tokenMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Baut die App, ohne zu lauschen und ohne den Worker zu starten.
 * Damit laesst sie sich in Tests ueber app.inject() ansprechen.
 */
export async function buildApp() {
  const cfg = getConfig();

  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? "info" },
    bodyLimit: 1024 * 1024,
  });

  // Ein leerer Body mit "application/json" ist fuer Fastify von Haus aus ein
  // Fehler (FST_ERR_CTP_EMPTY_JSON_BODY, HTTP 400). Genau so rufen aber viele
  // Clients Aktionen ohne Nutzdaten auf - die eigene Web-App tat es, iOS-Kurz-
  // befehle tun es ebenfalls. Statt jedem Aufrufer HTTP-Feinheiten aufzubuerden,
  // behandeln wir einen leeren Body als leeres Objekt.
  app.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (_request, body, done) => {
      const raw = typeof body === "string" ? body.trim() : "";
      if (!raw) return done(null, {});
      try {
        done(null, JSON.parse(raw));
      } catch {
        const err = new Error("Der Anfragetext ist kein gültiges JSON.") as Error & {
          statusCode?: number;
        };
        err.statusCode = 400;
        done(err, undefined);
      }
    },
  );

  // Fotos kommen als multipart - die Grenzen hier sind die letzte Instanz,
  // auch wenn die Web-App die Bilder vorher schon verkleinert.
  await app.register(fastifyMultipart, {
    limits: {
      fileSize: cfg.maxPhotoBytes,
      files: cfg.maxPhotosPerJob,
      fields: 4,
    },
  });

  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    // Die Web-App selbst ist offen - sie fragt das Token beim ersten Start ab.
    // Geschuetzt ist alles unter /api.
    if (!path.startsWith("/api/")) return;
    if (path === "/api/health" || path === "/api/version") return;

    const header = request.headers.authorization ?? "";
    const provided = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!provided || !tokenMatches(provided, cfg.appToken)) {
      return reply.code(401).send({ error: "Nicht autorisiert. Stimmt das Token?" });
    }
  });

  app.get("/api/health", async () => ({
    ok: true,
    ytdlp: await ytdlp.isAvailable(),
    // TikTok verlangt einen Browser-Fingerabdruck. Fehlt curl_cffi, scheitert es
    // dort mit einer Meldung, die nach einem kaputten Extraktor aussieht.
    impersonation: await ytdlp.hasImpersonation(),
    // Ohne JavaScript-Laufzeit gibt YouTube seine Untertitel nicht heraus.
    jsRuntime: await ytdlp.hasJsRuntime(),
    transcribeProvider: cfg.transcribeProvider,
    coverSource: cfg.coverSource,
    // Ohne Gemini-Key gibt es kein Lesen von Fotos - die Web-App blendet den
    // Bereich dann aus, statt einen Fehler erst nach dem Hochladen zu zeigen.
    fotos: Boolean(cfg.geminiApiKey),
    maxPhotos: cfg.maxPhotosPerJob,
    maxPhotoBytes: cfg.maxPhotoBytes,
    pdf: await pdfSupported(),
    // Damit sichtbar ist, ob sich auf der Platte etwas ansammelt.
    uploads: await uploadsSize(),
    photoRetentionDays: cfg.photoRetentionDays,
    // Wohin Rezepte geschrieben werden. Ob die Verbindung steht, zeigt
    // /api/mealie bzw. /api/notion - hier bleibt es ohne Netzanfrage.
    targets: activeTargets(),
  }));

  /* ── Kueche: Wochenplan, Einkauf, Was kann ich kochen ─────────────────── */

  const DATUM = /^\d{4}-\d{2}-\d{2}$/;
  /** Gemeinsame Pruefung: Mealie da, Zeitraum gueltig. */
  function zeitraum(q: Record<string, unknown>, reply: FastifyReply) {
    if (!mealieEnabled()) {
      reply.code(404).send({ error: "Dafür muss Mealie eingerichtet sein (MEALIE_URL, MEALIE_API_TOKEN)." });
      return undefined;
    }
    const start = typeof q.start === "string" && DATUM.test(q.start) ? q.start : today();
    const days = Math.min(Math.max(Number(q.days) || 7, 1), 14);
    const typ = ENTRY_TYPES.includes(q.type as EntryType) ? (q.type as EntryType) : "dinner";
    return { start, days, typ, end: addDays(start, days - 1) };
  }
  const fehler = (reply: FastifyReply, err: unknown) =>
    reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });

  app.get("/api/kitchen/shopping", async (request, reply) => {
    const z = zeitraum(request.query as Record<string, unknown>, reply);
    if (!z) return;
    try {
      const preview = await shoppingPreview(z.start, z.days);
      return { ...preview, approvals: approvalsOverlapping(z.start, z.end) };
    } catch (err) {
      return fehler(reply, err);
    }
  });

  app.post("/api/kitchen/shopping", async (request, reply) => {
    const body = (request.body ?? {}) as { start?: string; days?: number; keys?: unknown };
    const z = zeitraum(body as Record<string, unknown>, reply);
    if (!z) return;
    if (!Array.isArray(body.keys) || !body.keys.every((k) => typeof k === "string")) {
      return reply.code(400).send({ error: "Es fehlt die Auswahl der Zutaten." });
    }
    try {
      const r = await approveShopping(z.start, z.days, body.keys as string[]);
      recordApproval(z.start, z.end, r.lines);
      return r;
    } catch (err) {
      return fehler(reply, err);
    }
  });

  app.post("/api/kitchen/plan/suggest", async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const z = zeitraum(body, reply);
    if (!z) return;
    try {
      return await suggestPlan(z.start, z.days, z.typ, typeof body.wishes === "string" ? body.wishes : "");
    } catch (err) {
      return fehler(reply, err);
    }
  });

  app.post("/api/kitchen/plan/alternative", async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const z = zeitraum(body, reply);
    if (!z) return;
    const exclude = Array.isArray(body.exclude) ? body.exclude.filter((x) => typeof x === "string") : [];
    try {
      const alt = await alternative(z.start, z.days, z.typ, exclude as string[]);
      if (!alt) return reply.code(404).send({ error: "Keine weiteren Rezepte zur Auswahl." });
      return alt;
    } catch (err) {
      return fehler(reply, err);
    }
  });

  app.post("/api/kitchen/plan/apply", async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const z = zeitraum(body, reply);
    if (!z) return;
    const entries = Array.isArray(body.entries)
      ? (body.entries as { date?: unknown; recipeId?: unknown }[]).filter(
          (e): e is { date: string; recipeId: string } =>
            typeof e.date === "string" && DATUM.test(e.date) && typeof e.recipeId === "string",
        )
      : [];
    if (!entries.length) return reply.code(400).send({ error: "Der Plan ist leer." });
    try {
      return { added: await applyPlan(entries, z.typ) };
    } catch (err) {
      return fehler(reply, err);
    }
  });

  app.get("/api/kitchen/cook", async (request, reply) => {
    if (!mealieEnabled()) {
      return reply.code(404).send({ error: "Dafür muss Mealie eingerichtet sein." });
    }
    const q = request.query as { have?: string; missing?: string };
    if (!q.have?.trim()) return reply.code(400).send({ error: "Was ist denn da?" });
    try {
      return await cookSuggestions(q.have, Math.min(Math.max(Number(q.missing) || 3, 0), 10));
    } catch (err) {
      return fehler(reply, err);
    }
  });

  /** Prueft die Mealie-Verbindung: Adresse erreichbar, Token gueltig, wessen Konto. */
  app.get("/api/mealie", async (_request, reply) => {
    if (!mealieEnabled()) {
      return reply.code(404).send({
        error: "Mealie ist nicht eingerichtet. MEALIE_URL und MEALIE_API_TOKEN in der .env setzen.",
      });
    }
    try {
      const self = await mealieSelf();
      return {
        ok: true,
        url: cfg.mealieUrl,
        user: self.username ?? self.email,
        group: self.groupSlug,
        household: self.household,
      };
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  /** Prueft die Notion-Verbindung und zeigt das erkannte Schema. */
  app.get("/api/notion", async (_request, reply) => {
    if (!cfg.notionEnabled) {
      return reply.code(404).send({ error: "Notion ist abgeschaltet (NOTION_ENABLED=false)." });
    }
    try {
      const [schema, mapping] = await Promise.all([getDataSourceSchema(), loadMapping()]);
      return {
        database: schema.databaseTitle,
        dataSourceId: schema.dataSourceId,
        properties: schema.properties,
        mapping,
      };
    } catch (err) {
      return reply
        .code(502)
        .send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/jobs", async (request, reply) => {
    const body = request.body as { url?: unknown; urls?: unknown } | undefined;
    const raw = body?.url;

    // Mehrere Links auf einmal: als Liste, oder als Text, in dem sie stehen
    // (auch einer, dem eine App beim Teilen noch einen Satz voranstellt).
    const text = Array.isArray(body?.urls)
      ? body.urls.filter((u) => typeof u === "string").join("\n")
      : typeof raw === "string" && /\s/.test(raw.trim())
        ? raw
        : undefined;
    if (text !== undefined) {
      const urls = extractUrls(text);
      if (!urls.length) return reply.code(400).send({ error: "Darin steht kein Link." });
      if (urls.length > MAX_LINKS) {
        return reply
          .code(413)
          .send({ error: `Das sind ${urls.length} Links, möglich sind ${MAX_LINKS} auf einmal.` });
      }
      const jobs = urls.map(createJob);
      nudgeWorker();
      return reply.code(202).send({
        id: jobs[0]!.id,
        ids: jobs.map((j) => j.id),
        status: "queued",
        count: jobs.length,
        platform: detectPlatform(urls[0]!),
        message: `${jobs.length} Link(s) eingereiht.`,
      });
    }

    if (!isValidUrl(raw)) {
      return reply.code(400).send({ error: "Bitte eine gültige http(s)-URL schicken." });
    }

    const url = cleanUrl(raw);
    const job = createJob(url);
    nudgeWorker();

    return reply.code(202).send({
      id: job.id,
      status: job.status,
      url: job.url,
      platform: detectPlatform(url),
      message: "Eingereiht. Status unter /api/jobs/" + job.id,
    });
  });

  /**
   * Diktat als Text: vom Tastatur-Mikrofon in der Web-App oder aus einem
   * Siri-Kurzbefehl ("Text diktieren"). Beides braucht kein HTTPS - anders als
   * eine Aufnahme im Browser.
   */
  app.post("/api/jobs/diktat", async (request, reply) => {
    if (!cfg.geminiApiKey) {
      return reply.code(503).send({ error: "Für Diktate braucht es GEMINI_API_KEY." });
    }
    const text = (request.body as { text?: unknown } | undefined)?.text;
    if (typeof text !== "string" || text.trim().length < 3) {
      return reply.code(400).send({ error: "Das Diktat ist leer." });
    }
    // Grosszuegig, aber nicht grenzenlos: Ein ausfuehrliches Rezept hat ein
    // paar tausend Zeichen, das Zehnfache ist kein Diktat mehr.
    if (text.length > 30_000) {
      return reply.code(413).send({ error: "Das Diktat ist zu lang (höchstens 30.000 Zeichen)." });
    }
    const job = createDictationJob(text.trim());
    nudgeWorker();
    return reply.code(202).send({ id: job.id, status: job.status, kind: "diktat" });
  });

  /** Diktat als Audiodatei: Sprachmemo, Kurzbefehl "Audio aufnehmen" oder Aufnahme in der App. */
  app.post("/api/jobs/diktat/audio", async (request, reply) => {
    if (!cfg.geminiApiKey) {
      return reply.code(503).send({ error: "Für Diktate braucht es GEMINI_API_KEY." });
    }
    if (!request.isMultipart()) {
      return reply.code(400).send({ error: "Die Aufnahme muss als multipart/form-data kommen." });
    }

    const job = createAudioDraft();
    try {
      let name: string | undefined;
      for await (const part of request.parts()) {
        if (part.type !== "file") continue;
        if (name) throw new HttpError(400, "Bitte nur eine Aufnahme pro Diktat.");
        let data: Buffer;
        try {
          data = await part.toBuffer();
        } catch (err) {
          if ((err as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") {
            throw new HttpError(
              413,
              `Die Aufnahme überschreitet ${Math.round(cfg.maxPhotoBytes / 1024 / 1024)} MB.`,
            );
          }
          throw err;
        }
        const check = checkAudio(part.filename ?? "diktat.m4a", data.length);
        if (!check.ok) throw new HttpError(400, check.error);
        name = await savePhoto(job.id, 1, check.extension, data);
      }
      if (!name) throw new HttpError(400, "Es war keine Aufnahme dabei.");

      queuePhotoJob(job.id, [name]);
      nudgeWorker();
      return reply.code(202).send({ id: job.id, status: "queued", kind: "diktat" });
    } catch (err) {
      await removePhotos(job.id).catch(() => {});
      deleteJob(job.id);
      const status = err instanceof HttpError ? err.status : 400;
      return reply.code(status).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  /**
   * Abfotografiertes Rezept. Die Bilder kommen als multipart, der Job entsteht
   * erst dann - seine ID benennt den Ablageordner.
   */
  app.post("/api/jobs/foto", async (request, reply) => {
    if (!cfg.geminiApiKey) {
      return reply.code(503).send({
        error:
          "Ohne GEMINI_API_KEY können Fotos nicht gelesen werden. " +
          "Kostenlos unter aistudio.google.com → „Get API key“.",
      });
    }
    if (!request.isMultipart()) {
      return reply
        .code(400)
        .send({ error: "Die Fotos müssen als multipart/form-data geschickt werden." });
    }

    const job = createPhotoJob();
    const namen: string[] = [];

    try {
      const grenze = Math.max(cfg.maxPhotoBytes, cfg.maxPdfBytes);
      for await (const part of request.parts({ limits: { fileSize: grenze } })) {
        if (part.type !== "file") continue;
        if (namen.length >= cfg.maxPhotosPerJob) {
          throw new HttpError(
            400,
            `Höchstens ${cfg.maxPhotosPerJob} Fotos pro Rezept. ` +
              `Passt ein Rezept nicht auf so viele Seiten, lohnt sich eher ein Link.`,
          );
        }

        // Ueberschreitet eine Datei das Limit, bricht @fastify/multipart hier
        // mit FST_REQ_FILE_TOO_LARGE ab - wir bekommen also gar keinen Puffer
        // zu sehen, nicht etwa einen halben. Die Meldung uebersetzen wir, denn
        // "request file too large" sagt nicht, wo die Grenze liegt.
        const istPdf = isPdfName(part.filename ?? "");
        const erlaubt = istPdf ? cfg.maxPdfBytes : cfg.maxPhotoBytes;
        let data: Buffer | undefined;
        try {
          data = await part.toBuffer();
        } catch (err) {
          if ((err as { code?: string }).code !== "FST_REQ_FILE_TOO_LARGE") throw err;
        }
        if (!data || data.length > erlaubt) {
          throw new HttpError(
            413,
            `„${part.filename}“ überschreitet die Grenze von ` +
              `${Math.round(erlaubt / 1024 / 1024)} MB.` +
              (istPdf
                ? ""
                : ` Die Web-App verkleinert Fotos eigentlich vor dem Hochladen — ` +
                  `kam das Bild über einen Kurzbefehl, verkleinere es dort.`),
          );
        }

        if (istPdf) {
          if (!(await pdfSupported())) {
            throw new HttpError(503, "PDFs kann dieser Server noch nicht lesen (poppler-utils fehlt).");
          }
          if (!looksLikePdf(data)) throw new HttpError(400, `„${part.filename}“ ist keine PDF-Datei.`);
          namen.push(await savePhoto(job.id, namen.length + 1, ".pdf", data));
          continue;
        }

        const check = checkPhoto(part.filename ?? "foto.jpg", data.length);
        if (!check.ok) throw new HttpError(400, check.error);

        namen.push(await savePhoto(job.id, namen.length + 1, check.extension, data));
      }

      if (!namen.length) {
        throw new HttpError(400, "Es war kein Foto dabei.");
      }

      queuePhotoJob(job.id, namen);
      nudgeWorker();

      return reply.code(202).send({
        id: job.id,
        status: "queued",
        kind: "foto",
        photos: namen.length,
        message: `${namen.length} Foto(s) eingereiht. Status unter /api/jobs/${job.id}`,
      });
    } catch (err) {
      // Der Entwurf und die halb hochgeladenen Bilder sollen nicht liegen
      // bleiben, wenn der Upload scheitert.
      await removePhotos(job.id).catch(() => {});
      deleteJob(job.id);

      const status = err instanceof HttpError ? err.status : 400;
      const message = err instanceof Error ? err.message : String(err);
      return reply.code(status).send({ error: message });
    }
  });

  /** Ein hochgeladenes Foto ausliefern - fuer die Detailansicht der Web-App. */
  app.get("/api/jobs/:id/fotos/:index", async (request, reply) => {
    const { id, index } = request.params as { id: string; index: string };
    const job = getJob(id);
    if (!job || job.kind !== "foto") {
      return reply.code(404).send({ error: "Job nicht gefunden." });
    }

    const n = Number(index);
    const name = Number.isInteger(n) ? job.photos[n] : undefined;
    if (!name) return reply.code(404).send({ error: "Foto nicht gefunden." });

    const [pfad] = photoPaths(photoOwner(job), [name]);
    if (!pfad) return reply.code(404).send({ error: "Foto nicht gefunden." });

    // Nur aus der Liste des Jobs bedienen, nie aus dem Pfad der Anfrage - so
    // kann keine Nummer irgendwo anders hinzeigen.
    return reply
      .type(mimeForFile(name) ?? "application/octet-stream")
      .header("Cache-Control", "private, max-age=86400")
      .send(createReadStream(pfad));
  });

  app.get("/api/jobs", async (request) => {
    const query = request.query as { limit?: string };
    const limit = Math.min(Number(query.limit) || 50, 200);
    // Transkripte sind lang - in der Liste nur die Kurzfassung.
    return listJobs(limit).map(({ transcript, recipe, reading, ...rest }) => ({
      ...rest,
      hasTranscript: Boolean(transcript),
      recipeTitle: recipe?.titel ?? null,
    }));
  });

  app.get("/api/jobs/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = getJob(id);
    if (!job) return reply.code(404).send({ error: "Job nicht gefunden." });
    return job;
  });

  app.delete("/api/jobs/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = getJob(id);
    if (!job) return reply.code(404).send({ error: "Job nicht gefunden." });

    // Ein Stapel nimmt die daraus entstandenen Rezepte mit - sonst blieben sie
    // als Waisen im Verlauf stehen, ohne Bilder und ohne Zusammenhang.
    const kinder = childrenOf(id);
    for (const kind of kinder) deleteJob(kind.id);

    // Sonst blieben die Bilder als Karteileichen im Datenverzeichnis zurueck.
    // Bei einem Kind gehoeren sie dem Elternteil und bleiben dort liegen.
    if (job.kind === "foto" && !job.parentId) await removePhotos(id).catch(() => {});
    deleteJob(id);

    return reply.code(204).send();
  });

  /** Erneut versuchen - stellt den Job einfach wieder in die Warteschlange. */
  app.post("/api/jobs/:id/retry", async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = getJob(id);
    if (!job) return reply.code(404).send({ error: "Job nicht gefunden." });

    // Das Rezept steht schon, nur ein Ziel fehlt: Dann genuegt es, das fertige
    // Rezept dorthin zu schreiben. Die ganze Strecke noch einmal zu laufen
    // hiesse neue KI-Anfrage, womoeglich ein anderes Rezept - und das andere
    // Ziel bekaeme Aenderungen, um die niemand gebeten hat.
    const fehlend = Object.keys(job.targetErrors) as Target[];
    if (job.status === "done" && job.recipe && fehlend.length) {
      try {
        const result = await republish(job, job.recipe, fehlend);
        return {
          id,
          status: "done",
          errors: result.errors,
          mealieUrl: result.mealie?.url,
          pageUrl: result.notion?.pageUrl,
        };
      } catch (err) {
        return reply
          .code(502)
          .send({ error: err instanceof Error ? err.message : String(err) });
      }
    }

    if (job.kind === "foto" && job.photosDeleted) {
      return reply.code(409).send({
        error:
          "Die Fotos dieses Rezepts wurden nach dem erfolgreichen Durchlauf gelöscht. " +
          "Für einen neuen Anlauf lade sie bitte erneut hoch. Das Rezept selbst " +
          "kannst du hier weiterhin bearbeiten und erneut speichern.",
      });
    }

    updateJob(id, { status: "queued", step: "Wartet", error: null });
    nudgeWorker();
    return { id, status: "queued" };
  });

  /** Korrigiertes Rezept aus der Web-App erneut in alle Ziele schreiben. */
  /**
   * "Mit KI überarbeiten": liefert einen Vorschlag, speichert nichts. Der
   * Vorschlag landet im Editor; gespeichert wird ueber PUT .../recipe.
   */
  app.post("/api/jobs/:id/revise", async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = getJob(id);
    if (!job) return reply.code(404).send({ error: "Job nicht gefunden." });
    if (!job.recipe) {
      return reply.code(409).send({ error: "Zu diesem Eintrag gibt es noch kein Rezept." });
    }
    const anweisung = (request.body as { anweisung?: unknown } | undefined)?.anweisung;
    if (typeof anweisung !== "string" || anweisung.trim().length < 2) {
      return reply.code(400).send({ error: "Was soll sich ändern?" });
    }
    if (anweisung.length > 2000) {
      return reply.code(413).send({ error: "Die Anweisung ist zu lang (höchstens 2.000 Zeichen)." });
    }
    try {
      // Gespeicherte Rezepte zuerst durchs Schema: aeltere Eintraege tragen
      // sonst Altlasten wie doppelte Mengen in den Vorschlag.
      // Ein mitgeschickter Vorschlag geht vor: Dann wird er weiter verfeinert,
      // statt wieder beim gespeicherten Stand anzufangen.
      const mitgeschickt = (request.body as { recipe?: unknown }).recipe;
      const vorschlag = mitgeschickt ? RecipeSchema.safeParse(mitgeschickt) : undefined;
      if (vorschlag && !vorschlag.success) {
        return reply.code(400).send({ error: "Der mitgeschickte Vorschlag ist unvollständig." });
      }
      const aktuell = vorschlag ?? RecipeSchema.safeParse(job.recipe);
      const recipe = await reviseRecipe(aktuell.success ? aktuell.data : job.recipe, anweisung);
      return { recipe };
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  /** "Passt so": die Hinweise zum Pruefen ausblenden. */
  app.post("/api/jobs/:id/checked", async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!getJob(id)) return reply.code(404).send({ error: "Job nicht gefunden." });
    updateJob(id, { review: [] });
    return { ok: true };
  });

  /** Entscheidung zu einem aehnlichen Rezept, das schon in Mealie steht. */
  app.post("/api/jobs/:id/duplicate", async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = getJob(id);
    if (!job) return reply.code(404).send({ error: "Job nicht gefunden." });
    if (!job.duplicate) return reply.code(409).send({ error: "Hier ist nichts mehr zu entscheiden." });
    const aktion = (request.body as { aktion?: unknown } | undefined)?.aktion;
    try {
      if (aktion === "behalten") updateJob(id, { duplicate: null });
      else if (aktion === "ersetzen") await replaceExisting(job);
      else if (aktion === "verwerfen") {
        await discardNew(job);
        if (job.kind === "foto" && !job.parentId) await removePhotos(id).catch(() => {});
        deleteJob(id);
      } else return reply.code(400).send({ error: "Behalten, ersetzen oder verwerfen?" });
      return { ok: true };
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  /** Eigenes Foto des gekochten Gerichts als Titelbild in Mealie. */
  app.post("/api/jobs/:id/cover", async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = getJob(id);
    if (!job) return reply.code(404).send({ error: "Job nicht gefunden." });
    if (!job.mealieSlug) {
      return reply.code(409).send({ error: "Dieses Rezept steht noch nicht in Mealie." });
    }
    if (!request.isMultipart()) {
      return reply.code(400).send({ error: "Das Foto muss als multipart/form-data kommen." });
    }
    const part = await request.file();
    if (!part) return reply.code(400).send({ error: "Es war kein Foto dabei." });
    let data: Buffer;
    try {
      data = await part.toBuffer();
    } catch {
      return reply.code(413).send({ error: "Das Foto ist zu groß." });
    }
    const check = checkPhoto(part.filename, data.length);
    if (!check.ok) return reply.code(400).send({ error: check.error });
    try {
      await uploadImage(job.mealieSlug, { data, mimeType: mimeForFile(part.filename)! });
      return { ok: true };
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  /** Feste Vorlieben - gelten ab dem naechsten neu erfassten Rezept. */
  app.get("/api/preferences", async () => ({ items: loadPreferences() }));
  app.put("/api/preferences", async (request, reply) => {
    const parsed = PreferencesSchema.safeParse((request.body as { items?: unknown } | undefined)?.items);
    if (!parsed.success) {
      return reply.code(400).send({
        error: `Bitte je Vorliebe 2 bis 200 Zeichen, höchstens ${MAX_PREFERENCES} Stück.`,
      });
    }
    savePreferences(parsed.data);
    return { items: parsed.data };
  });

  app.put("/api/jobs/:id/recipe", async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = getJob(id);
    if (!job) return reply.code(404).send({ error: "Job nicht gefunden." });

    const parsed = RecipeSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: "Das Rezept ist unvollständig.",
        issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      });
    }

    try {
      const result = await republish(job, parsed.data);
      return {
        ok: true,
        pageUrl: result.notion?.pageUrl,
        mealieUrl: result.mealie?.url,
        updated: result.updated,
        errors: result.errors,
      };
    } catch (err) {
      return reply
        .code(502)
        .send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Jede Datei der Web-App bei jedem Laden kurz beim Server nachfragen lassen
  // (ETag, meist 304) - sonst lieferte ein Zwischenspeicher nach einem Update
  // die alte Fassung.
  const webDir = join(here, "web");
  const version = webVersion(webDir);
  const indexHtml = versionedIndex(readFileSync(join(webDir, "index.html"), "utf8"), version);
  const sendIndex = (reply: FastifyReply) =>
    reply.type("text/html; charset=utf-8").header("Cache-Control", "no-cache").send(indexHtml);

  /** Leicht und ohne Token: Die App fragt das bei jedem Zurueckkehren. */
  app.get("/api/version", async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    return { webVersion: version };
  });
  app.get("/", (_request, reply) => sendIndex(reply));
  app.get("/index.html", (_request, reply) => sendIndex(reply));

  await app.register(fastifyStatic, {
    root: webDir,
    index: false,
    cacheControl: false,
    setHeaders: (reply) => void reply.header("Cache-Control", "no-cache"),
  });

  /** Zeigt die fertigen Kurzbefehl-Werte mit der echten Adresse und dem Token. */
  app.get("/setup", (_request, reply) => reply.sendFile("setup.html"));

  // Deep-Links der Web-App auf die index.html leiten.
  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith("/api/")) {
      return reply.code(404).send({ error: "Unbekannter Endpunkt." });
    }
    return sendIndex(reply);
  });

  return app;
}

async function main(): Promise<void> {
  const cfg = getConfig();
  const app = await buildApp();

  if (cfg.appToken === "bitte-aendern") {
    app.log.warn(
      "APP_TOKEN steht noch auf dem Beispielwert. Bitte in der .env aendern: openssl rand -hex 32",
    );
  }

  if (cfg.ytdlpAutoUpdate) {
    // Nicht abwarten: die Plattform-Anpassungen von yt-dlp sind wichtig, aber der
    // Server soll deswegen nicht spaeter erreichbar sein.
    void ytdlp.selfUpdate();
  }

  app.log.info(
    cfg.coverSource === "ai" || cfg.coverSource === "thumbnail+ai"
      ? `Titelbild: ${cfg.coverSource} (${coverImageBlocker() || cfg.imageModel})`
      : `Titelbild: ${cfg.coverSource}`,
  );

  startWorker();
  await app.listen({ port: cfg.port, host: cfg.host });
  app.log.info(`Web-App: http://<server-ip>:${cfg.port}`);
}

// Nur ausfuehren, wenn die Datei direkt gestartet wurde - ein Import aus den
// Tests soll keinen Server hochziehen.
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
