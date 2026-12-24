import { execFile } from "node:child_process";
import { readdir, rm } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { promisify } from "node:util";

/**
 * PDF-Seiten werden zu Bildern. Danach laeuft alles wie bei abfotografierten
 * Seiten: Aufteilen in Rezepte, Vorschau, zweiter Anlauf.
 */

const run = promisify(execFile);
/** Lange Kante - dieselbe Groesse, auf die die Web-App Fotos verkleinert. */
const KANTE = 1800;

export const isPdfName = (name: string) => extname(name).toLowerCase() === ".pdf";

/** Die Endung allein sagt nichts - eine PDF-Datei beginnt mit "%PDF-". */
export function looksLikePdf(data: Buffer): boolean {
  return data.subarray(0, 1024).includes("%PDF-");
}

let vorhanden: Promise<boolean> | undefined;
export function pdfSupported(): Promise<boolean> {
  vorhanden ??= run("pdftoppm", ["-v"]).then(
    () => true,
    () => false,
  );
  return vorhanden;
}

export async function pdfPageCount(path: string): Promise<number> {
  try {
    const { stdout } = await run("pdfinfo", [path], { timeout: 30_000 });
    const n = Number(/^Pages:\s+(\d+)/m.exec(stdout)?.[1]);
    if (n > 0) return n;
  } catch (err) {
    if (/password/i.test(String((err as { stderr?: string }).stderr ?? err))) {
      throw new Error("Die PDF ist mit einem Passwort geschützt. Bitte ohne Schutz speichern.");
    }
  }
  throw new Error("Die PDF lässt sich nicht öffnen. Ist die Datei vollständig?");
}

/** Schreibt die Seiten neben die PDF und liefert ihre Dateinamen in Reihenfolge. */
export async function pdfToImages(dir: string, name: string): Promise<string[]> {
  const praefix = `${basename(name, extname(name))}-seite`;
  await run(
    "pdftoppm",
    ["-jpeg", "-scale-to", String(KANTE), join(dir, name), join(dir, praefix)],
    { timeout: 180_000 },
  );
  const seiten = (await readdir(dir)).filter((n) => n.startsWith(`${praefix}-`));
  // pdftoppm fuellt mit Nullen auf - trotzdem nach Zahl sortieren.
  const nummer = (n: string) => Number(/-(\d+)\.jpg$/.exec(n)?.[1]);
  return seiten.sort((a, b) => nummer(a) - nummer(b));
}

/**
 * Ersetzt in der Dateiliste jede PDF durch ihre Seiten. Fotos bleiben an ihrer
 * Stelle, damit die Reihenfolge stimmt.
 */
export async function expandPdfs(dir: string, names: string[], maxPages: number): Promise<string[]> {
  if (!names.some(isPdfName)) return names;
  let gesamt = names.filter((n) => !isPdfName(n)).length;
  for (const n of names.filter(isPdfName)) gesamt += await pdfPageCount(join(dir, n));
  if (gesamt > maxPages) {
    throw new Error(
      `Das sind zusammen ${gesamt} Seiten, möglich sind ${maxPages} auf einmal. ` +
        `Bitte die PDF teilen oder nur die Rezeptseiten speichern.`,
    );
  }
  const result: string[] = [];
  for (const n of names) {
    if (!isPdfName(n)) result.push(n);
    else {
      result.push(...(await pdfToImages(dir, n)));
      await rm(join(dir, n), { force: true });
    }
  }
  return result;
}
