import type { Recipe } from "./llm/recipeSchema.ts";
import type { RecipeMode } from "./extract/photo.ts";

/**
 * Was an einem fertigen Rezept einen Blick wert ist.
 *
 * Bewusst aus dem Ergebnis abgeleitet statt das Modell zu fragen, wie sicher
 * es sich ist: Die Kennzeichnungen "(geschätzt)", "(ergänzt)" und
 * "[unleserlich]" verlangt der Prompt ohnehin, und sie stehen nachpruefbar da.
 */

/** Hier ist eine fehlende Menge normal. */
const OHNE_MENGE_OK =
  /salz|pfeffer|wasser|\böl\b|öl$|gewürz|kräuter|petersilie|basilikum|schnittlauch|muskat|zum (servieren|garnieren|bestreuen|bestäuben|braten|einfetten)|nach (geschmack|belieben|bedarf)|optional/i;

export function reviewHints(
  recipe: Recipe,
  opts: { mode?: RecipeMode; abschrift?: string } = {},
): string[] {
  const hinweise: string[] = [];
  const eintraege = recipe.zutaten.flatMap((g) => g.eintraege);

  if (opts.mode === "erfinden") {
    hinweise.push("Rezept nur nach dem Foto des Gerichts entwickelt");
  } else {
    const ergaenzt =
      eintraege.filter((e) => /\(ergänzt\)/i.test(`${e.menge ?? ""} ${e.zutat}`)).length +
      recipe.schritte.filter((s) => /\(ergänzt\)/i.test(s)).length;
    if (ergaenzt) {
      hinweise.push(ergaenzt === 1 ? "1 Angabe von der KI ergänzt" : `${ergaenzt} Angaben von der KI ergänzt`);
    }
  }

  const fertig = JSON.stringify([recipe.zutaten, recipe.schritte]);
  if (/\[?unleserlich\]?/i.test(`${opts.abschrift ?? ""} ${fertig}`)) {
    hinweise.push("Eine Stelle auf der Vorlage war nicht lesbar");
  }

  const ohne = eintraege
    .filter((e) => !e.menge?.trim() && !OHNE_MENGE_OK.test(e.zutat))
    .map((e) => e.lebensmittel?.trim() || e.zutat);
  if (ohne.length) {
    const namen = ohne.slice(0, 3).join(", ") + (ohne.length > 3 ? ` und ${ohne.length - 3} weitere` : "");
    hinweise.push(`Menge fehlt: ${namen}`);
  }

  if (!recipe.portionen) hinweise.push("Portionen nicht bekannt");
  else if (/geschätzt/i.test(recipe.portionen)) hinweise.push("Portionen geschätzt");

  return hinweise;
}
