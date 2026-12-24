import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { getConfig } from "../config.ts";
import type { Recipe } from "../llm/recipeSchema.ts";
import type { PhotoReading } from "../extract/photo.ts";
import type { SimilarRecipe } from "../mealie/similar.ts";

/**
 * "draft" ist die Zwischenstufe eines Foto-Jobs: Die Zeile existiert schon
 * (ihre ID benennt den Ablageordner), die Bilder sind aber noch nicht alle da.
 * Der Worker nimmt nur "queued" - ein Entwurf kann also nicht halbfertig
 * losrennen.
 */
export type JobStatus = "draft" | "queued" | "running" | "done" | "failed";

/**
 * Woher das Rezept kommt: ein Link, hochgeladene Fotos oder ein Diktat.
 *
 * Ein Diktat kommt als Text (Tastatur-Diktat, Siri-Kurzbefehl) oder als
 * Audiodatei (Sprachmemo, Aufnahme in der App). Die Audiodatei liegt dann wie
 * Fotos unter data/uploads/<id>/ und steht in `photos` - das Feld heisst aus
 * historischen Gruenden so, gemeint ist "hochgeladene Dateien".
 */
export type JobKind = "link" | "foto" | "diktat";

export interface Job {
  id: string;
  kind: JobKind;
  url: string;
  /** Nur bei kind="foto": Dateinamen unter data/uploads/<besitzer>/, in Reihenfolge. */
  photos: string[];
  /**
   * Gesetzt bei einem Rezept, das aus einem Stapel stammt. Die Bilder liegen
   * dann beim Elternteil - ein Kochbuch wird nicht fuer jedes Rezept erneut
   * auf die Platte geschrieben.
   */
  parentId: string | null;
  /**
   * Die bereits gelesene Abschrift. Der Elternteil liest den Stapel einmal und
   * teilt ihn auf; die Kinder muessen die Bilder dann nicht noch einmal an das
   * Modell schicken.
   */
  reading: PhotoReading | null;
  /**
   * Die Bilder wurden nach dem Erfolg geloescht. Sie sind dann weder anzuzeigen
   * noch fuer einen zweiten Anlauf zu gebrauchen.
   */
  photosDeleted: boolean;
  status: JobStatus;
  step: string;
  error: string | null;
  title: string | null;
  platform: string | null;
  textSource: string | null;
  transcript: string | null;
  recipe: Recipe | null;
  notionPageId: string | null;
  notionPageUrl: string | null;
  notionUpdated: boolean;
  mealieSlug: string | null;
  mealieUrl: string | null;
  /**
   * Woher das Titelbild kam: die Adresse des Vorschaubilds oder - bei Fotos -
   * der Dateiname des Bildes, das das Gericht zeigt. Damit bekommt ein Ziel,
   * das erst im zweiten Anlauf erreicht wird, dasselbe Titelbild.
   */
  coverRef: string | null;
  /**
   * Der Hinweis oben auf der Seite, wenn die KI ergaenzt oder frei entwickelt
   * hat. Gespeichert, damit er eine Korrektur in der Web-App uebersteht - die
   * schreibt die Seite neu.
   */
  aiNotice: string | null;
  /**
   * Ziele, in die das Rezept NICHT geschrieben werden konnte, mit Grund. Leer,
   * wenn alles geklappt hat. Der Job gilt trotzdem als fertig, sobald es
   * mindestens ein Ziel erreicht hat - der Rest laesst sich nachholen.
   */
  targetErrors: Partial<Record<"notion" | "mealie", string>>;
  /** Was einen Blick wert ist (siehe review.ts). Leer, sobald du es bestaetigt hast. */
  review: string[];
  /** Ein sehr aehnliches Rezept, das schon in Mealie steht - wartet auf deine Entscheidung. */
  duplicate: SimilarRecipe | null;
  createdAt: string;
  updatedAt: string;
  durationMs: number | null;
}

interface Row {
  id: string;
  kind: JobKind;
  url: string;
  photos_json: string | null;
  parent_id: string | null;
  reading_json: string | null;
  photos_deleted: number | null;
  status: JobStatus;
  step: string;
  error: string | null;
  title: string | null;
  platform: string | null;
  text_source: string | null;
  transcript: string | null;
  recipe_json: string | null;
  notion_page_id: string | null;
  notion_page_url: string | null;
  notion_updated: number;
  mealie_slug: string | null;
  mealie_url: string | null;
  cover_ref: string | null;
  ai_notice: string | null;
  target_errors_json: string | null;
  review_json: string | null;
  duplicate_json: string | null;
  created_at: string;
  updated_at: string;
  duration_ms: number | null;
}

let db: Database.Database | undefined;

function connect(): Database.Database {
  if (db) return db;
  const cfg = getConfig();
  mkdirSync(cfg.dataDir, { recursive: true });

  db = new Database(join(cfg.dataDir, "jobs.db"));
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id              TEXT PRIMARY KEY,
      kind            TEXT NOT NULL DEFAULT 'link',
      url             TEXT NOT NULL DEFAULT '',
      photos_json     TEXT,
      parent_id       TEXT,
      reading_json    TEXT,
      photos_deleted  INTEGER NOT NULL DEFAULT 0,
      status          TEXT NOT NULL,
      step            TEXT NOT NULL DEFAULT '',
      error           TEXT,
      title           TEXT,
      platform        TEXT,
      text_source     TEXT,
      transcript      TEXT,
      recipe_json     TEXT,
      notion_page_id  TEXT,
      notion_page_url TEXT,
      notion_updated  INTEGER NOT NULL DEFAULT 0,
      mealie_slug     TEXT,
      mealie_url      TEXT,
      cover_ref       TEXT,
      ai_notice       TEXT,
      target_errors_json TEXT,
      review_json     TEXT,
      duplicate_json  TEXT,
      created_at      TEXT NOT NULL,
      updated_at      TEXT NOT NULL,
      duration_ms     INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_jobs_status  ON jobs(status);
  `);
  migrate(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS approvals (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      start_date TEXT NOT NULL,
      end_date   TEXT NOT NULL,
      lines      INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  return db;
}

/**
 * Freigegebene Einkaeufe. Nur ein Protokoll - es verhindert nichts, aber die
 * Web-App kann warnen, bevor dieselbe Woche ein zweites Mal in der
 * Einkaufsliste landet.
 */
export function recordApproval(start: string, end: string, lines: number): void {
  connect()
    .prepare(`INSERT INTO approvals (start_date, end_date, lines, created_at) VALUES (?, ?, ?, ?)`)
    .run(start, end, lines, new Date().toISOString());
}

export function approvalsOverlapping(
  start: string,
  end: string,
): { start: string; end: string; lines: number; createdAt: string }[] {
  return connect()
    .prepare(
      `SELECT start_date AS start, end_date AS end, lines, created_at AS createdAt
       FROM approvals WHERE start_date <= ? AND end_date >= ? ORDER BY created_at DESC`,
    )
    .all(end, start) as { start: string; end: string; lines: number; createdAt: string }[];
}

/**
 * Nachtraegliche Spalten fuer bestehende Datenbanken.
 *
 * CREATE TABLE IF NOT EXISTS laesst eine vorhandene Tabelle unveraendert - wer
 * schon Jobs erfasst hat, bekaeme die neuen Spalten sonst nie. Deshalb hier
 * einzeln nachziehen, was fehlt.
 */
function migrate(handle: Database.Database): void {
  const vorhanden = new Set(
    (handle.prepare(`PRAGMA table_info(jobs)`).all() as Array<{ name: string }>).map(
      (c) => c.name,
    ),
  );
  const nachtraeglich: Array<[string, string]> = [
    ["kind", `ALTER TABLE jobs ADD COLUMN kind TEXT NOT NULL DEFAULT 'link'`],
    ["photos_json", `ALTER TABLE jobs ADD COLUMN photos_json TEXT`],
    ["parent_id", `ALTER TABLE jobs ADD COLUMN parent_id TEXT`],
    ["reading_json", `ALTER TABLE jobs ADD COLUMN reading_json TEXT`],
    ["photos_deleted", `ALTER TABLE jobs ADD COLUMN photos_deleted INTEGER NOT NULL DEFAULT 0`],
    ["mealie_slug", `ALTER TABLE jobs ADD COLUMN mealie_slug TEXT`],
    ["mealie_url", `ALTER TABLE jobs ADD COLUMN mealie_url TEXT`],
    ["cover_ref", `ALTER TABLE jobs ADD COLUMN cover_ref TEXT`],
    ["ai_notice", `ALTER TABLE jobs ADD COLUMN ai_notice TEXT`],
    ["target_errors_json", `ALTER TABLE jobs ADD COLUMN target_errors_json TEXT`],
    ["review_json", `ALTER TABLE jobs ADD COLUMN review_json TEXT`],
    ["duplicate_json", `ALTER TABLE jobs ADD COLUMN duplicate_json TEXT`],
  ];
  for (const [spalte, sql] of nachtraeglich) {
    if (!vorhanden.has(spalte)) {
      handle.exec(sql);
      console.log(`[jobs] Spalte "${spalte}" ergaenzt.`);
    }
  }
}

function toJob(row: Row): Job {
  return {
    id: row.id,
    // Alte Zeilen haben die Spalte nicht - die stammen alle aus der Link-Zeit.
    kind: row.kind ?? "link",
    url: row.url,
    photos: row.photos_json ? (JSON.parse(row.photos_json) as string[]) : [],
    parentId: row.parent_id ?? null,
    reading: row.reading_json ? (JSON.parse(row.reading_json) as PhotoReading) : null,
    photosDeleted: row.photos_deleted === 1,
    status: row.status,
    step: row.step,
    error: row.error,
    title: row.title,
    platform: row.platform,
    textSource: row.text_source,
    transcript: row.transcript,
    recipe: row.recipe_json ? (JSON.parse(row.recipe_json) as Recipe) : null,
    notionPageId: row.notion_page_id,
    notionPageUrl: row.notion_page_url,
    notionUpdated: row.notion_updated === 1,
    mealieSlug: row.mealie_slug ?? null,
    mealieUrl: row.mealie_url ?? null,
    coverRef: row.cover_ref ?? null,
    aiNotice: row.ai_notice ?? null,
    targetErrors: row.target_errors_json ? JSON.parse(row.target_errors_json) : {},
    review: row.review_json ? (JSON.parse(row.review_json) as string[]) : [],
    duplicate: row.duplicate_json ? (JSON.parse(row.duplicate_json) as SimilarRecipe) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    durationMs: row.duration_ms,
  };
}

export function createJob(url: string): Job {
  return insert({ kind: "link", url, photos: [] });
}

/**
 * Ein Foto-Job wird in zwei Schritten angelegt: erst die Zeile (fuer die ID,
 * die den Ablageordner benennt), dann die Dateinamen. Deshalb darf er ohne
 * Fotos entstehen - eingereiht wird er erst mit setPhotos().
 */
export function createPhotoJob(): Job {
  return insert({ kind: "foto", url: "", photos: [], status: "draft" });
}

/** Ein Diktat als Text - sofort eingereiht. Der Text liegt im Transkript. */
export function createDictationJob(text: string): Job {
  const job = insert({ kind: "diktat", url: "", photos: [] });
  updateJob(job.id, { transcript: text, textSource: "Diktat" });
  return getJob(job.id)!;
}

/** Ein Diktat als Audiodatei - erst Entwurf, eingereiht wird mit queuePhotoJob(). */
export function createAudioDraft(): Job {
  return insert({ kind: "diktat", url: "", photos: [], status: "draft" });
}

function insert(opts: {
  kind: JobKind;
  url: string;
  photos: string[];
  status?: JobStatus;
}): Job {
  const now = new Date().toISOString();
  const id = randomUUID();
  const status = opts.status ?? "queued";
  connect()
    .prepare(
      `INSERT INTO jobs (id, kind, url, photos_json, status, step, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      opts.kind,
      opts.url,
      opts.photos.length ? JSON.stringify(opts.photos) : null,
      status,
      status === "draft" ? "Fotos werden hochgeladen" : "Wartet",
      now,
      now,
    );
  const job = getJob(id);
  if (!job) throw new Error("Job konnte nicht angelegt werden.");
  return job;
}

/**
 * Ein Rezept aus einem Stapel. Die Bilder bleiben beim Elternteil liegen -
 * ein abfotografiertes Kochbuch wird nicht fuer jedes Rezept erneut auf die
 * Platte geschrieben.
 */
export function createChildJob(opts: {
  parentId: string;
  photos: string[];
  reading: PhotoReading;
  title?: string;
}): Job {
  const now = new Date().toISOString();
  const id = randomUUID();
  connect()
    .prepare(
      `INSERT INTO jobs
         (id, kind, url, photos_json, parent_id, reading_json, title,
          status, step, created_at, updated_at)
       VALUES (?, 'foto', '', ?, ?, ?, ?, 'queued', 'Wartet', ?, ?)`,
    )
    .run(
      id,
      JSON.stringify(opts.photos),
      opts.parentId,
      JSON.stringify(opts.reading),
      opts.title ?? null,
      now,
      now,
    );
  const job = getJob(id);
  if (!job) throw new Error("Job konnte nicht angelegt werden.");
  return job;
}

export function childrenOf(parentId: string): Job[] {
  const rows = connect()
    .prepare(`SELECT * FROM jobs WHERE parent_id = ? ORDER BY created_at ASC`)
    .all(parentId) as Row[];
  return rows.map(toJob);
}

/** Schliesst einen Foto-Job ab: Dateinamen eintragen und einreihen. */
export function queuePhotoJob(id: string, photos: string[]): void {
  connect()
    .prepare(
      `UPDATE jobs SET photos_json = ?, status = 'queued', step = 'Wartet', updated_at = ?
       WHERE id = ?`,
    )
    .run(JSON.stringify(photos), new Date().toISOString(), id);
}

export function getJob(id: string): Job | undefined {
  const row = connect().prepare(`SELECT * FROM jobs WHERE id = ?`).get(id) as Row | undefined;
  return row ? toJob(row) : undefined;
}

export function listJobs(limit = 50): Job[] {
  const rows = connect()
    .prepare(
      `SELECT * FROM jobs WHERE status != 'draft' ORDER BY created_at DESC LIMIT ?`,
    )
    .all(limit) as Row[];
  return rows.map(toJob);
}

export function nextQueuedJob(): Job | undefined {
  const row = connect()
    .prepare(`SELECT * FROM jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1`)
    .get() as Row | undefined;
  return row ? toJob(row) : undefined;
}

type Patch = Partial<{
  reading: PhotoReading | null;
  photosDeleted: boolean;
  photos: string[];
  status: JobStatus;
  step: string;
  error: string | null;
  title: string | null;
  platform: string | null;
  textSource: string | null;
  transcript: string | null;
  recipe: Recipe | null;
  notionPageId: string | null;
  notionPageUrl: string | null;
  notionUpdated: boolean;
  mealieSlug: string | null;
  mealieUrl: string | null;
  coverRef: string | null;
  aiNotice: string | null;
  targetErrors: Partial<Record<"notion" | "mealie", string>>;
  review: string[];
  duplicate: SimilarRecipe | null;
  durationMs: number | null;
}>;

const COLUMN: Record<keyof Patch, string> = {
  reading: "reading_json",
  photosDeleted: "photos_deleted",
  photos: "photos_json",
  status: "status",
  step: "step",
  error: "error",
  title: "title",
  platform: "platform",
  textSource: "text_source",
  transcript: "transcript",
  recipe: "recipe_json",
  notionPageId: "notion_page_id",
  notionPageUrl: "notion_page_url",
  notionUpdated: "notion_updated",
  mealieSlug: "mealie_slug",
  mealieUrl: "mealie_url",
  coverRef: "cover_ref",
  aiNotice: "ai_notice",
  targetErrors: "target_errors_json",
  review: "review_json",
  duplicate: "duplicate_json",
  durationMs: "duration_ms",
};

export function updateJob(id: string, patch: Patch): void {
  const sets: string[] = [];
  const values: unknown[] = [];

  for (const [key, value] of Object.entries(patch) as Array<[keyof Patch, unknown]>) {
    sets.push(`${COLUMN[key]} = ?`);
    if (key === "recipe" || key === "reading" || key === "photos" || key === "duplicate") {
      values.push(value ? JSON.stringify(value) : null);
    } else if (key === "targetErrors" || key === "review") {
      const leer = !value || Object.keys(value as object).length === 0;
      values.push(leer ? null : JSON.stringify(value));
    } else if (key === "notionUpdated" || key === "photosDeleted") {
      values.push(value ? 1 : 0);
    } else values.push(value ?? null);
  }
  if (!sets.length) return;

  sets.push("updated_at = ?");
  values.push(new Date().toISOString(), id);

  connect()
    .prepare(`UPDATE jobs SET ${sets.join(", ")} WHERE id = ?`)
    .run(...(values as never[]));
}

export function deleteJob(id: string): void {
  connect().prepare(`DELETE FROM jobs WHERE id = ?`).run(id);
}

/** Nach einem Absturz mitten im Lauf haengengebliebene Jobs zurueckstellen. */
export function requeueStaleJobs(): number {
  const { changes } = connect()
    .prepare(`UPDATE jobs SET status = 'queued', step = 'Wartet' WHERE status = 'running'`)
    .run();
  return changes;
}

/**
 * Entwuerfe, bei denen das Hochladen abgebrochen wurde. Sie tauchen nirgends
 * auf und wuerden sonst samt Bildern liegen bleiben.
 */
export function staleDrafts(olderThanMinutes = 60): Job[] {
  const grenze = new Date(Date.now() - olderThanMinutes * 60_000).toISOString();
  const rows = connect()
    .prepare(`SELECT * FROM jobs WHERE status = 'draft' AND created_at < ?`)
    .all(grenze) as Row[];
  return rows.map(toJob);
}

export function closeDb(): void {
  db?.close();
  db = undefined;
}
