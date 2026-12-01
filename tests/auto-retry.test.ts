import { describe, it, expect, beforeEach } from "vitest";

process.env.APP_TOKEN = "testtoken123";
process.env.NOTION_TOKEN = "ntn_test";
process.env.NOTION_DATABASE_ID = "0".repeat(32);
process.env.GEMINI_API_KEY = "testkey";
process.env.LOG_LEVEL = "silent";

const { planeNeuenAnlauf, resetAutoRetries, AUTO_RETRY_MINUTES } =
  await import("../src/jobs/worker.ts");

const ueberlastet = () => Object.assign(new Error("überlastet"), { voruebergehend: true });

describe("Automatischer neuer Versuch bei überlastetem Gemini", () => {
  beforeEach(() => resetAutoRetries());

  it("plant erst nach 5, dann nach 20 Minuten, danach nicht mehr", () => {
    const jetzt = new Date("2026-12-01T16:42:00Z");
    const a = planeNeuenAnlauf("job1", ueberlastet(), jetzt);
    expect(a?.inMinuten).toBe(AUTO_RETRY_MINUTES[0]);
    expect(a?.hinweis).toBe("Neuer Versuch automatisch um 17:47 Uhr");
    expect(planeNeuenAnlauf("job1", ueberlastet(), jetzt)?.inMinuten).toBe(AUTO_RETRY_MINUTES[1]);
    expect(planeNeuenAnlauf("job1", ueberlastet(), jetzt)).toBeUndefined();
    // Ein anderer Job hat sein eigenes Kontingent.
    expect(planeNeuenAnlauf("job2", ueberlastet(), jetzt)).toBeDefined();
  });

  it("lässt andere Fehler stehen", () => {
    expect(planeNeuenAnlauf("job1", new Error("Key abgelehnt"))).toBeUndefined();
    expect(planeNeuenAnlauf("job1", "irgendwas")).toBeUndefined();
  });
});
