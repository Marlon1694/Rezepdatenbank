import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { getConfig } from "./config.ts";

/**
 * Feste Vorlieben: "immer für 4 Personen", "Heißluft statt Ober-/Unterhitze".
 *
 * Sie liegen als Datei im Datenordner und werden bei jedem Rezept frisch
 * gelesen - eine Aenderung in den Einstellungen gilt damit sofort fuer das
 * naechste. Bestehende Rezepte bleiben, wie sie sind.
 */

export const MAX_PREFERENCES = 30;

export const PreferencesSchema = z
  .array(
    z.object({
      text: z.string().trim().min(2).max(200),
      aktiv: z.boolean().default(true),
    }),
  )
  .max(MAX_PREFERENCES);

export type Preference = z.infer<typeof PreferencesSchema>[number];

const datei = () => join(getConfig().dataDir, "vorlieben.json");

export function loadPreferences(): Preference[] {
  let raw: string;
  try {
    raw = readFileSync(datei(), "utf8");
  } catch {
    return []; // Noch nie gespeichert.
  }
  try {
    return PreferencesSchema.parse(JSON.parse(raw));
  } catch (err) {
    // An einer beschaedigten Datei darf kein Rezept scheitern.
    console.warn(`[vorlieben] nicht lesbar, wird uebergangen: ${String(err)}`);
    return [];
  }
}

export function savePreferences(liste: Preference[]): void {
  mkdirSync(getConfig().dataDir, { recursive: true });
  // Erst daneben schreiben, dann umbenennen: Ein Abbruch mittendrin laesst so
  // die alte Fassung stehen statt einer halben.
  const temp = `${datei()}.neu`;
  writeFileSync(temp, JSON.stringify(liste, null, 2));
  renameSync(temp, datei());
}

export function activePreferences(): string[] {
  return loadPreferences()
    .filter((p) => p.aktiv)
    .map((p) => p.text);
}

/** Was die KI wegen der Vorlieben geaendert hat - steht oben auf der Seite. */
export function preferenceNotice(angepasst: string[] | null | undefined): string {
  const liste = (angepasst ?? []).map((a) => a.trim().replace(/\.$/, "")).filter(Boolean);
  return liste.length ? `An deine Vorlieben angepasst: ${liste.join("; ")}.` : "";
}
