import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Zwei Projekte: kostenlos zuerst, bezahlt, wenn das Kontingent erschoepft ist.
 * Das Double antwortet je nach Key - "frei" kann auf Limit stehen.
 */
const aufrufe: string[] = [];
let freiAmLimit = false;
let ueberlastet: string[] = [];

vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    apiKey: string;
    models: { generateContent: () => Promise<{ text: string }> };
    constructor(opts: { apiKey: string }) {
      this.apiKey = opts.apiKey;
      this.models = {
        generateContent: async () => {
          aufrufe.push(this.apiKey);
          if (this.apiKey === "frei" && freiAmLimit) {
            throw Object.assign(new Error("quota"), { status: 429 });
          }
          if (ueberlastet.includes(this.apiKey)) {
            throw new Error(
              '{"error":{"code":503,"message":"high demand","status":"UNAVAILABLE"}}',
            );
          }
          return { text: JSON.stringify({ von: this.apiKey }) };
        },
      };
    }
  },
}));

process.env.APP_TOKEN = "testtoken123";
process.env.NOTION_TOKEN = "ntn_test";
process.env.NOTION_DATABASE_ID = "0".repeat(32);
process.env.LOG_LEVEL = "silent";
process.env.GEMINI_FALLBACK_MODEL = "";

const { resetConfigCache } = await import("../src/config.ts");
const { getGemini, getImageClient, resetGemini, generateJson, lohntNeuerAnlauf } =
  await import("../src/llm/gemini.ts");

/** Wartezeiten zwischen den Versuchen ueberspringen. */
async function ohneWarten<T>(p: Promise<T>): Promise<T> {
  vi.useFakeTimers();
  try {
    const settled = p.then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e }),
    );
    await vi.runAllTimersAsync();
    const r = await settled;
    if (r.ok) return r.v;
    throw r.e;
  } finally {
    vi.useRealTimers();
  }
}

function mitKeys(frei: string, bezahlt?: string) {
  process.env.GEMINI_API_KEY = frei;
  if (bezahlt === undefined) delete process.env.GEMINI_PAID_API_KEY;
  else process.env.GEMINI_PAID_API_KEY = bezahlt;
  resetConfigCache();
  resetGemini();
  aufrufe.length = 0;
  freiAmLimit = false;
  ueberlastet = [];
}

const frage = () => generateJson({ prompt: "x", schema: {} }) as Promise<{ von: string }>;
const keyVon = (c: unknown) => (c as { apiKey: string }).apiKey;

describe("Kostenloses und bezahltes Projekt", () => {
  beforeEach(() => mitKeys("frei", "bezahlt"));

  it("nimmt zuerst den kostenlosen Key", async () => {
    expect((await frage()).von).toBe("frei");
    expect(aufrufe).toEqual(["frei"]);
  });

  it("wechselt bei erschöpftem Kontingent sofort auf den bezahlten", async () => {
    freiAmLimit = true;
    expect((await frage()).von).toBe("bezahlt");
    // Ein Versuch beim freien, keine Wartezeit, dann der bezahlte.
    expect(aufrufe).toEqual(["frei", "bezahlt"]);
  });

  it("lässt den kostenlosen danach eine Weile in Ruhe", async () => {
    freiAmLimit = true;
    await frage();
    aufrufe.length = 0;
    expect((await frage()).von).toBe("bezahlt");
    expect(aufrufe).toEqual(["bezahlt"]);
  });

  it("weicht bei überlastetem Modell nach einem zweiten Versuch auf den bezahlten aus", async () => {
    ueberlastet = ["frei"];
    expect((await ohneWarten(frage())).von).toBe("bezahlt");
    expect(aufrufe).toEqual(["frei", "frei", "bezahlt"]);
    // Überlastet ist nicht "Limit erreicht": der kostenlose ruht danach nicht.
    ueberlastet = [];
    aufrufe.length = 0;
    expect((await frage()).von).toBe("frei");
  });

  it("meldet eine Überlastung auf beiden Keys als vorübergehend", async () => {
    ueberlastet = ["frei", "bezahlt"];
    const err = await ohneWarten(frage()).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/überlastet – auch über den bezahlten Key/);
    expect((err as Error).message).toMatch(/von selbst noch einmal/);
    expect(lohntNeuerAnlauf(err)).toBe(true);
    expect(aufrufe.filter((k) => k === "frei")).toHaveLength(2);
  });

  it("schickt Titelbilder immer über den bezahlten Key", () => {
    expect(keyVon(getImageClient())).toBe("bezahlt");
    expect(keyVon(getGemini())).toBe("frei");
  });
});

describe("Nur kostenloser Key", () => {
  beforeEach(() => mitKeys("frei"));

  it("nimmt ihn für alles, auch für Titelbilder", async () => {
    expect((await frage()).von).toBe("frei");
    expect(getImageClient()).toBe(getGemini());
  });

  it("meldet das erschöpfte Kontingent mit Hinweis auf den bezahlten Key", async () => {
    freiAmLimit = true;
    vi.useFakeTimers();
    const p = frage().catch((e: Error) => e.message);
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    expect(await p).toMatch(/GEMINI_PAID_API_KEY/);
  });

  it("probiert ein überlastetes Modell ohne bezahlten Key die volle Runde", async () => {
    ueberlastet = ["frei"];
    const err = await ohneWarten(frage()).catch((e: Error) => e);
    expect(aufrufe).toHaveLength(5);
    expect(lohntNeuerAnlauf(err)).toBe(true);
    expect((err as Error).message).not.toMatch(/bezahlten Key/);
  });

  it("hält ein Limit nicht für vorübergehend", async () => {
    freiAmLimit = true;
    const err = await ohneWarten(frage()).catch((e: Error) => e);
    expect(lohntNeuerAnlauf(err)).toBe(false);
  });
});
