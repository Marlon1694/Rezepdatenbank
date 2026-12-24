import type { Recipe } from "../llm/recipeSchema.ts";
import { mealie, mealieSelf, recipeLink, type Page } from "./client.ts";

/** "Hast du schon": gibt es in Mealie bereits ein sehr aehnliches Rezept? */

export interface SimilarRecipe {
  slug: string;
  name: string;
  url: string;
}

const FUELLWOERTER = new Set(
  ("mit und in im aus auf an am vom von zum zur der die das dem den ein eine einfach einfache " +
    "einfacher schnell schnelle schneller lecker leckere leckerer mein meine omas bestes beste rezept")
    .split(" "),
);

/** Woerter eines Titels, vergleichbar gemacht: "Tomatensauce" = "Tomatensoße". */
export function titleWords(titel: string): string[] {
  return titel
    .toLowerCase()
    .replace(/\s*\(\d+\)$/, "")
    .replace(/sauce/g, "sosse")
    .replace(/soße/g, "sosse")
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !FUELLWOERTER.has(w));
}

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 0; i < s.length - 1; i++) {
    const b = s.slice(i, i + 2);
    m.set(b, (m.get(b) ?? 0) + 1);
  }
  return m;
}

/** 0 bis 1. Die Reihenfolge der Woerter zaehlt nicht. */
export function titleSimilarity(a: string, b: string): number {
  const x = titleWords(a).sort().join("");
  const y = titleWords(b).sort().join("");
  if (!x || !y) return 0;
  if (x === y) return 1;
  const bx = bigrams(x);
  const by = bigrams(y);
  let gemeinsam = 0;
  for (const [k, n] of bx) gemeinsam += Math.min(n, by.get(k) ?? 0);
  return (2 * gemeinsam) / Math.max(1, x.length - 1 + (y.length - 1));
}

const zutat = (s: string) => titleWords(s).join("");

/** Anteil gemeinsamer Zutaten, bezogen auf die kuerzere Liste. */
export function ingredientOverlap(a: string[], b: string[]): number {
  const x = new Set(a.map(zutat).filter(Boolean));
  const y = new Set(b.map(zutat).filter(Boolean));
  if (!x.size || !y.size) return 0;
  return [...x].filter((z) => y.has(z)).length / Math.min(x.size, y.size);
}

/**
 * Fast gleicher Titel genuegt. Ist er nur aehnlich ("Orzo-Pfanne mit Hähnchen",
 * "Orzo mit Hähnchen und Brokkoli"), muessen auch die Zutaten passen - sonst
 * hiesse jede zweite Lasagne "hast du schon".
 */
export function isSimilar(titel: number, zutaten: number): boolean {
  if (titel >= 0.95) return true;
  if (titel >= 0.8) return zutaten >= 0.4;
  return titel >= 0.5 && zutaten >= 0.7;
}

interface MealieDetail {
  slug: string;
  name: string;
  recipeIngredient?: { food?: { name?: string } | null }[];
}

export async function findSimilar(
  recipe: Recipe,
  ownSlug: string,
): Promise<SimilarRecipe | undefined> {
  const page = await mealie<Page<{ slug: string; name: string }>>("/recipes", {
    query: { perPage: -1 },
  });
  const kandidaten = page.items
    .filter((r) => r.slug !== ownSlug)
    .map((r) => ({ ...r, titel: titleSimilarity(recipe.titel, r.name ?? "") }))
    .filter((r) => r.titel >= 0.5)
    .sort((a, b) => b.titel - a.titel)
    .slice(0, 5);

  const eigene = recipe.zutaten.flatMap((g) => g.eintraege.map((e) => e.lebensmittel || ""));
  for (const k of kandidaten) {
    const voll = await mealie<MealieDetail>(`/recipes/${encodeURIComponent(k.slug)}`);
    const seine = (voll.recipeIngredient ?? []).map((i) => i.food?.name ?? "");
    if (isSimilar(k.titel, ingredientOverlap(eigene, seine))) {
      const self = await mealieSelf();
      return { slug: k.slug, name: k.name, url: recipeLink(self.groupSlug, k.slug) };
    }
  }
  return undefined;
}
