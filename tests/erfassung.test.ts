import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Der ganze Weg vom Einreichen bis Mealie: Vorlieben, Hinweise zum Prüfen,
 * "hast du schon", mehrere Links, PDF, eigenes Titelbild. Die KI ist
 * nachgestellt, Mealie nachgebaut - samt seiner Regel, dass zwei Rezepte nicht
 * gleich heissen dürfen.
 */

const ki = { prompts: [] as string[], bilder: [] as number[], antwort: {} as unknown };
vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    models = {
      generateContent: async (req: { contents: { parts: { text?: string }[] }[] }) => {
        const parts = req.contents[0]!.parts;
        ki.prompts.push(parts.at(-1)!.text!);
        ki.bilder.push(parts.length - 1);
        const lesen = parts.length > 1;
        return {
          text: JSON.stringify(
            lesen
              ? { rezepte: [{ titel: "Heftrezept", abschrift: "200 g Mehl ".repeat(20), art: "rezept", bild_indizes: [0], zeigt_gericht: false, fehlt: [] }] }
              : ki.antwort,
          ),
        };
      },
    };
  },
}));

type Rec = Record<string, unknown> & { id: string; slug: string; name: string };
const mealieDb = new Map<string, Rec>();
const bilder: { slug: string; bytes: number }[] = [];
const refs: Record<string, { id: string; name: string }[]> = {};
let n = 1;
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9äöüß]+/g, "-").replace(/^-|-$/g, "");

const dataDir = mkdtempSync(join(tmpdir(), "rezepte-erfassung-"));
Object.assign(process.env, {
  APP_TOKEN: "testtoken123",
  NOTION_ENABLED: "false",
  DATA_DIR: dataDir,
  GEMINI_API_KEY: "k",
  COVER_SOURCE: "none",
  YTDLP_AUTO_UPDATE: "false",
  LOG_LEVEL: "silent",
  NEW_RECIPE_STATUS: "",
  MAX_PHOTOS_PER_JOB: "3",
  DELETE_PHOTOS_AFTER_SUCCESS: "false",
  MEALIE_API_TOKEN: "m",
});

let server: Server;
let app: Awaited<ReturnType<(typeof import("../src/server.ts"))["buildApp"]>>;
let store: typeof import("../src/jobs/store.ts");
const auth = { authorization: "Bearer testtoken123" };

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const p = url.pathname.replace("/api", "");
    if (p === "/users/self") return send(200, { id: "u", groupSlug: "home" });
    if (p.startsWith("/media/")) {
      res.writeHead(200, { "content-type": "image/webp" });
      return res.end(Buffer.from("neues-bild"));
    }
    if (/^\/(organizers\/\w+|units|foods)$/.test(p)) {
      const liste = (refs[p] ??= []);
      if (req.method === "GET") return send(200, { items: liste });
      const neu = { id: `r${n++}`, ...JSON.parse(raw.toString()) };
      liste.push(neu);
      return send(201, neu);
    }
    if (p === "/recipes" && req.method === "GET") {
      const m = /^orgURL = "(.*)"$/.exec(url.searchParams.get("queryFilter") ?? "");
      return send(200, { items: [...mealieDb.values()].filter((r) => !m || r.orgURL === m[1]) });
    }
    if (p === "/recipes") {
      let { name } = JSON.parse(raw.toString()) as { name: string };
      const basis = name;
      for (let i = 1; mealieDb.has(slugify(name)); i++) name = `${basis} (${i})`;
      const slug = slugify(name);
      mealieDb.set(slug, { id: `id${n++}`, slug, name });
      return send(201, slug);
    }
    const bild = /^\/recipes\/([^/]+)\/image$/.exec(p);
    if (bild) {
      bilder.push({ slug: decodeURIComponent(bild[1]!), bytes: raw.length });
      return send(200, {});
    }
    const slug = decodeURIComponent(p.split("/")[2] ?? "");
    const r = mealieDb.get(slug);
    if (!r) return send(404, { detail: "not found" });
    if (req.method === "GET") return send(200, r);
    mealieDb.delete(slug);
    if (req.method === "DELETE") return send(200, r);
    const neu = { ...r, ...JSON.parse(raw.toString()) } as Rec;
    neu.slug = neu.name === r.name ? r.slug : slugify(neu.name);
    if (mealieDb.has(neu.slug)) {
      mealieDb.set(slug, r);
      return send(400, { detail: "Recipe already exists" });
    }
    mealieDb.set(neu.slug, neu);
    return send(200, neu);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.MEALIE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  store = await import("../src/jobs/store.ts");
  app = await (await import("../src/server.ts")).buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
  store.closeDb();
  server.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const antwort = (over: Record<string, unknown> = {}) => ({
  emoji: "🍝",
  titel: "Hackbällchen in Tomatensoße",
  tags: ["Schnell"],
  zeit_text: "30 Minuten",
  zutaten: [
    {
      gruppe: "Zutaten",
      eintraege: [
        { menge: "500 g", zutat: "Hackfleisch", anzahl: 500, einheit: "g", lebensmittel: "Hackfleisch" },
        { menge: "400 g", zutat: "Tomaten", anzahl: 400, einheit: "g", lebensmittel: "Tomate" },
        { menge: "1", zutat: "Zwiebel", anzahl: 1, lebensmittel: "Zwiebel" },
      ],
    },
  ],
  schritte: ["Formen.", "Braten."],
  portionen: "4",
  ...over,
});

beforeEach(() => {
  mealieDb.clear();
  bilder.length = 0;
  ki.prompts.length = 0;
  ki.bilder.length = 0;
  ki.antwort = antwort();
});

const post = (url: string, payload: unknown) =>
  app.inject({ method: "POST", url, headers: auth, payload: payload as object });

async function fertig(id: string) {
  await vi.waitFor(
    () => expect(["done", "failed"]).toContain(store.getJob(id)?.status),
    { timeout: 20_000, interval: 30 },
  );
  return store.getJob(id)!;
}
async function diktat(text = "Mach mir Hackbällchen") {
  const res = await post("/api/jobs/diktat", { text });
  return fertig(res.json().id);
}
function datei(name: string, data: Buffer) {
  const b = "----t";
  return {
    headers: { ...auth, "content-type": `multipart/form-data; boundary=${b}` },
    payload: Buffer.concat([
      Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="foto"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
      data,
      Buffer.from(`\r\n--${b}--\r\n`),
    ]),
  };
}

describe("Vorlieben", () => {
  const put = (items: unknown) =>
    app.inject({ method: "PUT", url: "/api/preferences", headers: auth, payload: { items } });

  it("lassen sich jederzeit ändern und gelten sofort für das nächste Rezept", async () => {
    expect((await put([{ text: "Immer für 4 Personen" }, { text: "Ohne Sahne", aktiv: false }])).statusCode).toBe(200);
    ki.antwort = antwort({ angepasst: ["von 2 auf 4 Personen umgerechnet"] });
    const job = await diktat();
    expect(ki.prompts[0]).toContain("- Immer für 4 Personen");
    expect(ki.prompts[0]).not.toContain("Ohne Sahne");
    expect(job.aiNotice).toContain("An deine Vorlieben angepasst: von 2 auf 4 Personen umgerechnet.");
    expect(JSON.stringify([...mealieDb.values()][0]!.notes)).toContain("An deine Vorlieben angepasst");

    await put([{ text: "Heißluft statt Ober-/Unterhitze" }]);
    await diktat("Noch eins bitte");
    expect(ki.prompts.at(-1)).toContain("- Heißluft");
    expect(ki.prompts.at(-1)).not.toContain("4 Personen\n");

    await put([]);
    await diktat("Und noch eins");
    expect(ki.prompts.at(-1)).not.toContain("Meine Vorlieben");
  });

  it("weist Unbrauchbares ab und übergeht eine beschädigte Datei", async () => {
    expect((await put([{ text: "x" }])).statusCode).toBe(400);
    expect((await put("alles")).statusCode).toBe(400);
    writeFileSync(join(dataDir, "vorlieben.json"), "{kaputt");
    const res = await app.inject({ method: "GET", url: "/api/preferences", headers: auth });
    expect(res.json()).toEqual({ items: [] });
  });
});

describe("Bitte prüfen", () => {
  it("nennt Geschätztes und Fehlendes, bis es bestätigt ist", async () => {
    const a = antwort({ portionen: "4 (geschätzt)" });
    a.zutaten[0]!.eintraege.push({ zutat: "Parmesan" } as never, { zutat: "Salz" } as never);
    ki.antwort = a;
    const job = await diktat();
    expect(job.review).toEqual(["Menge fehlt: Parmesan", "Portionen geschätzt"]);
    await post(`/api/jobs/${job.id}/checked`, {});
    expect(store.getJob(job.id)!.review).toEqual([]);
  });

  it("ist nach dem Speichern erledigt, und ein sauberes Rezept hat keine Hinweise", async () => {
    expect((await diktat()).review).toEqual([]);
    ki.antwort = antwort({ titel: "Suppe", portionen: undefined });
    const job = await diktat();
    expect(job.review).toEqual(["Portionen nicht bekannt"]);
    await app.inject({ method: "PUT", url: `/api/jobs/${job.id}/recipe`, headers: auth, payload: job.recipe as object });
    expect(store.getJob(job.id)!.review).toEqual([]);
  });
});

describe("Hast du schon?", () => {
  async function zwei() {
    const alt = await diktat();
    ki.antwort = antwort({ schritte: ["Neu formen.", "Neu braten."] });
    const neu = await diktat("Hackbällchen, andere Art");
    return { alt, neu };
  }

  it("speichert auch das zweite gleichnamige Rezept und fragt nach", async () => {
    const { alt, neu } = await zwei();
    expect(alt.duplicate).toBeNull();
    expect(neu.status).toBe("done");
    expect(neu.targetErrors).toEqual({});
    expect([...mealieDb.values()].map((r) => r.name)).toEqual([
      "Hackbällchen in Tomatensoße",
      "Hackbällchen in Tomatensoße (1)",
    ]);
    expect(neu.duplicate).toMatchObject({ slug: alt.mealieSlug, name: alt.title });

    // Auch eine spätere Korrektur darf nicht am Namen scheitern.
    const put = await app.inject({ method: "PUT", url: `/api/jobs/${neu.id}/recipe`, headers: auth, payload: neu.recipe as object });
    expect(put.json().errors).toEqual({});
  });

  it("behalten: beide bleiben, die Frage ist weg", async () => {
    const { neu } = await zwei();
    await post(`/api/jobs/${neu.id}/duplicate`, { aktion: "behalten" });
    expect(mealieDb.size).toBe(2);
    expect(store.getJob(neu.id)!.duplicate).toBeNull();
    expect((await post(`/api/jobs/${neu.id}/duplicate`, { aktion: "verwerfen" })).statusCode).toBe(409);
    expect(mealieDb.size).toBe(2);
  });

  it("ersetzen: der neue Inhalt und das neue Bild kommen in das alte Rezept", async () => {
    const { alt, neu } = await zwei();
    const altId = mealieDb.get(alt.mealieSlug!)!.id;
    const res = await post(`/api/jobs/${neu.id}/duplicate`, { aktion: "ersetzen" });
    expect(res.statusCode).toBe(200);
    expect(mealieDb.size).toBe(1);
    const r = [...mealieDb.values()][0]!;
    expect(r.id).toBe(altId);
    expect(JSON.stringify(r.recipeInstructions)).toContain("Neu braten.");
    expect(bilder.at(-1)?.slug).toBe(alt.mealieSlug);
    expect(store.getJob(neu.id)).toMatchObject({ mealieSlug: alt.mealieSlug, duplicate: null, targetErrors: {} });
  });

  it("ersetzen löscht nichts, wenn das alte Rezept inzwischen fehlt", async () => {
    const { alt, neu } = await zwei();
    mealieDb.delete(alt.mealieSlug!);
    const res = await post(`/api/jobs/${neu.id}/duplicate`, { aktion: "ersetzen" });
    expect(res.statusCode).toBe(502);
    expect(mealieDb.has(neu.mealieSlug!)).toBe(true);
  });

  it("verwerfen: nur das neue verschwindet", async () => {
    const { alt, neu } = await zwei();
    await post(`/api/jobs/${neu.id}/duplicate`, { aktion: "verwerfen" });
    expect([...mealieDb.keys()]).toEqual([alt.mealieSlug]);
    expect(store.getJob(neu.id)).toBeUndefined();
  });

  it("erkennt ähnliche Titel nur, wenn auch die Zutaten passen", async () => {
    const { titleSimilarity, isSimilar } = await import("../src/mealie/similar.ts");
    expect(titleSimilarity("Hackbällchen in Tomatensoße", "Einfache Hackbällchen mit Tomatensauce")).toBe(1);
    expect(titleSimilarity("Kartoffelsuppe", "Apfelkuchen")).toBeLessThan(0.5);
    const lasagne = titleSimilarity("Lasagne", "Vegetarische Lasagne");
    expect(isSimilar(lasagne, 0.3)).toBe(false);
    expect(isSimilar(titleSimilarity("Orzo mit Hähnchen", "Orzo mit Hähnchen und Brokkoli"), 0.9)).toBe(true);
  });
});

describe("Mehrere Links", () => {
  it("findet sie im Text, ohne Doppelte", async () => {
    const res = await post("/api/jobs", {
      url: "Schau mal: http://127.0.0.1:1/a.\nhttp://127.0.0.1:1/b http://127.0.0.1:1/a",
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ count: 2 });
    expect(res.json().ids.map((id: string) => store.getJob(id)!.url)).toEqual([
      "http://127.0.0.1:1/a",
      "http://127.0.0.1:1/b",
    ]);
  });
  it("sagt, wenn kein Link dabei oder es zu viele sind", async () => {
    expect((await post("/api/jobs", { url: "nur Text hier" })).statusCode).toBe(400);
    const viele = Array.from({ length: 51 }, (_, i) => `http://127.0.0.1:1/${i}`);
    expect((await post("/api/jobs", { urls: viele })).statusCode).toBe(413);
  });
});

/** Eine echte kleine PDF mit so vielen Seiten - pur gebaut, ohne Bibliothek. */
function pdf(seiten: number): Buffer {
  const kids = Array.from({ length: seiten }, (_, i) => `${i + 3} 0 R`).join(" ");
  const obj = [
    "<</Type/Catalog/Pages 2 0 R>>",
    `<</Type/Pages/Kids[${kids}]/Count ${seiten}>>`,
    ...Array.from({ length: seiten }, () => "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 300]>>"),
  ];
  let out = "%PDF-1.4\n";
  const pos = obj.map((o, i) => {
    const p = out.length;
    out += `${i + 1} 0 obj${o}endobj\n`;
    return p;
  });
  const xref = out.length;
  out += `xref\n0 ${obj.length + 1}\n0000000000 65535 f \n${pos.map((p) => `${String(p).padStart(10, "0")} 00000 n \n`).join("")}`;
  return Buffer.from(`${out}trailer<</Size ${obj.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`);
}
const poppler = (() => {
  try {
    execFileSync("pdftoppm", ["-v"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!poppler)("PDF", () => {
  it("wird Seite für Seite gelesen wie Fotos", async () => {
    const res = await app.inject({ method: "POST", url: "/api/jobs/foto", ...datei("heft.pdf", pdf(2)) });
    const job = await fertig(res.json().id);
    expect(job.error).toBeNull();
    expect(job.photos).toEqual(["1-seite-1.jpg", "1-seite-2.jpg"]);
    expect(ki.bilder[0]).toBe(2);
  });
  it("sagt bei zu vielen Seiten, wie viele möglich sind", async () => {
    const res = await app.inject({ method: "POST", url: "/api/jobs/foto", ...datei("buch.pdf", pdf(5)) });
    expect((await fertig(res.json().id)).error).toContain("5 Seiten, möglich sind 3");
  });
  it("nimmt keine umbenannte Datei an", async () => {
    const res = await app.inject({ method: "POST", url: "/api/jobs/foto", ...datei("x.pdf", Buffer.from("hallo")) });
    expect(res.statusCode).toBe(400);
  });
});

describe("Von Hand ändern", () => {
  it("nimmt gelöschte Tags auch aus Mealie, eigene dort bleiben", async () => {
    ki.antwort = antwort({ tags: ["Schnell", "Backen"], kueche: "Spanisch" });
    const job = await diktat();
    const r = mealieDb.get(job.mealieSlug!)! as unknown as { tags: { id: string; name: string }[]; recipeCategory: { name: string }[] };
    r.tags.push({ id: "eigen", name: "Lieblingsessen" });
    await app.inject({
      method: "PUT", url: `/api/jobs/${job.id}/recipe`, headers: auth,
      payload: { ...job.recipe, tags: ["Schnell"], kueche: "Italienisch" },
    });
    const neu = mealieDb.get(job.mealieSlug!)! as unknown as typeof r;
    expect(neu.tags.map((t) => t.name).sort()).toEqual(["Lieblingsessen", "Schnell"]);
    expect(neu.recipeCategory.map((c) => c.name)).toEqual(["Italienisch"]);
  });
});

describe("Eigenes Titelbild", () => {
  it("landet in Mealie", async () => {
    const job = await diktat();
    const url = `/api/jobs/${job.id}/cover`;
    expect((await app.inject({ method: "POST", url, ...datei("essen.jpg", Buffer.from("jpeg")) })).statusCode).toBe(200);
    expect(bilder.at(-1)?.slug).toBe(job.mealieSlug);
    expect((await app.inject({ method: "POST", url, ...datei("essen.txt", Buffer.from("x")) })).statusCode).toBe(400);
  });
});
