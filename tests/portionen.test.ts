import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

/** Die Web-App hat keinen Build-Schritt - die Datei wird so geladen, wie sie ist. */
const quelle = readFileSync(new URL("../src/web/portionen.js", import.meta.url), "utf8");
const { skaliereMenge, lesePortionen, schritteMitMengen, zerlegeZutat } = new Function(
  `${quelle}; return { skaliereMenge, lesePortionen, schritteMitMengen, zerlegeZutat };`,
)() as {
  skaliereMenge: (t: string, f: number) => string;
  lesePortionen: (t: string | null) => { zahl: number | null; rest: string };
  zerlegeZutat: (m: string, z: string) => Record<string, unknown>;
  schritteMitMengen: (s: string[]) => number[];
};

describe("skaliereMenge", () => {
  it.each([
    ["200 g", 2, "400 g"],
    ["200 g", 4 / 3, "265 g"],
    ["1,5 kg", 4 / 3, "2 kg"],
    ["1/2 TL", 3, "1,5 TL"],
    ["1 1/2 EL", 2, "3 EL"],
    ["1½ Tassen", 2, "3 Tassen"],
    ["½", 2, "1"],
    ["1-2 Zehen", 2, "2-4 Zehen"],
    ["1-1,6 kg", 0.5, "0,5-0,8 kg"],
    ["1 cup (ca. 120 g)", 2, "2 cup (ca. 240 g)"],
    ["1 Dose (400 g)", 2, "2 Dose (400 g)"],
    ["2 x 125 g", 2, "4 x 125 g"],
    ["1 Glas à 200 ml", 3, "3 Glas à 200 ml"],
    ["200 ml 30 % Sahne", 2, "400 ml 30 % Sahne"],
    ["etwas", 2, "etwas"],
    ["", 2, ""],
  ])("%s mal %d ist %s", (text, faktor, soll) => {
    expect(skaliereMenge(text, faktor)).toBe(soll);
  });
});

it("liest Portionen in allen vorkommenden Formen", () => {
  expect(lesePortionen("3 (geschätzt)")).toEqual({ zahl: 3, rest: "" });
  expect(lesePortionen("12 Stück")).toEqual({ zahl: 12, rest: "Stück" });
  expect(lesePortionen("3-4 Personen")).toEqual({ zahl: 3, rest: "Personen" });
  expect(lesePortionen(null)).toEqual({ zahl: null, rest: "" });
});

it("findet Schritte mit Mengen, aber keine Zeiten und Temperaturen", () => {
  expect(schritteMitMengen(["Bei 200 °C 30 Minuten backen.", "100 g Butter schmelzen."])).toEqual([2]);
});

it("zerlegt von Hand eingegebene Zutaten, aber nur wenn es glatt aufgeht", () => {
  expect(zerlegeZutat("2 EL", "Olivenöl, mild")).toEqual({ anzahl: 2, einheit: "EL", lebensmittel: "Olivenöl" });
  expect(zerlegeZutat("1 1/2 TL", "Salz")).toEqual({ anzahl: 1.5, einheit: "TL", lebensmittel: "Salz" });
  expect(zerlegeZutat("1-2", "Zwiebeln")).toEqual({ anzahl: 1, lebensmittel: "Zwiebeln" });
  expect(zerlegeZutat("½ Bund", "Petersilie")).toMatchObject({ anzahl: 0.5, einheit: "Bund" });
  expect(zerlegeZutat("1 Dose (400 g)", "Tomaten")).toEqual({});
  expect(zerlegeZutat("etwas", "Pfeffer")).toEqual({});
});
