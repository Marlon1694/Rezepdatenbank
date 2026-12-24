import { deleteMealieRecipe, downloadImage, getMealieRecipe, uploadImage } from "../mealie/recipes.ts";
import { MealieError } from "../mealie/client.ts";
import { republish } from "./republish.ts";
import { getJob, updateJob, type Job } from "./store.ts";

/**
 * Das neue Rezept steht bereits in Mealie, wenn du dich entscheidest - so geht
 * nichts verloren, wenn du es nie tust.
 */

async function holen(slug: string, welches: string) {
  try {
    return await getMealieRecipe(slug);
  } catch (err) {
    if (err instanceof MealieError && err.status === 404) {
      throw new Error(
        `Das ${welches} Rezept ist in Mealie nicht mehr zu finden – gelöscht oder umbenannt. ` +
          `Bitte dort direkt aufräumen und hier „Beide behalten“ wählen.`,
      );
    }
    throw err;
  }
}

/** Das neue wieder aus Mealie nehmen. */
export async function discardNew(job: Job): Promise<void> {
  if (!job.mealieSlug) return;
  await holen(job.mealieSlug, "neue");
  await deleteMealieRecipe(job.mealieSlug);
}

/**
 * Der Inhalt des neuen kommt in das alte Rezept. Das alte bleibt also bestehen
 * - mit Bewertung, Kategorien und seinen Eintraegen im Wochenplan.
 */
export async function replaceExisting(job: Job): Promise<void> {
  const { duplicate, mealieSlug, recipe } = job;
  if (!duplicate || !mealieSlug || !recipe) throw new Error("Hier ist nichts zu ersetzen.");

  // Erst sicherstellen, dass beide da sind - danach wird geloescht.
  await holen(duplicate.slug, "vorhandene");
  const neu = await holen(mealieSlug, "neue");
  const bild = await downloadImage(neu.id);

  // Zuerst das neue weg: Zwei gleiche Namen laesst Mealie nicht zu. Scheitert
  // danach das Schreiben, liegt das Rezept noch hier - "nachtragen" holt es nach.
  await deleteMealieRecipe(mealieSlug);
  updateJob(job.id, {
    mealieSlug: duplicate.slug,
    mealieUrl: duplicate.url,
    duplicate: null,
    targetErrors: { ...job.targetErrors, mealie: "Ersetzen nicht abgeschlossen." },
  });
  const publish = await republish(getJob(job.id)!, recipe, ["mealie"]);
  if (bild && publish.mealie) {
    await uploadImage(publish.mealie.slug, bild).catch((err: unknown) =>
      console.warn(`[mealie] Titelbild nicht übernommen: ${String(err)}`),
    );
  }
}
