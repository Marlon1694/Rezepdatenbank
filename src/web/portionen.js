/* Portionen umrechnen - reine Funktionen, geprüft in tests/portionen.test.ts. */

const BRUECHE = { "½": 0.5, "¼": 0.25, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3, "⅛": 0.125 };
/* "1 1/2", "1½", "1/2", "½", "1,5", "200" */
const ZAHL = /(\d+)\s+(\d+)\/(\d+)|(\d+)\/(\d+)|(\d*)\s?([½¼¾⅓⅔⅛])|(\d+(?:[.,]\d+)?)/g;
/* Bei diesen steht die Größe dahinter: "1 Dose (400 g)", "2 x 125 g", "1 Glas à 200 ml". */
const BEHAELTER = /\b(dosen?|packung(en)?|päckchen|pck|pkg|glas|gläser|becher|beutel|flaschen?|tüten?|würfel|kugeln?|tafeln?|stücke?)\b/i;

/** Küchentauglich runden: 267 g werden 265 g, 1,33 Eier werden 1,25. */
function rundeMenge(n, einheit = "") {
  if (/^\s*(kg|l|liter)\b/i.test(einheit)) return Math.round(n * 100) / 100;
  if (n >= 100) return Math.round(n / 5) * 5;
  if (n >= 20) return Math.round(n);
  if (n >= 0.25) return Math.round(n * 4) / 4;
  return Math.round(n * 100) / 100;
}

/** Eine Mengenangabe umrechnen. Text ohne Zahl ("etwas") bleibt, wie er ist. */
function skaliereMenge(text, faktor) {
  if (!text || faktor === 1) return text;
  // Ab hier steht die Größe eines Behälters - davon braucht man mehr, sie wächst nicht.
  let grenze = text.length;
  const mal = /\d\s*[x×]\s*(?=\d)|\sà\s/i.exec(text);
  if (mal) grenze = mal.index + 1;
  const klammer = text.indexOf("(");
  if (klammer > 0 && BEHAELTER.test(text.slice(0, klammer))) grenze = Math.min(grenze, klammer);

  return text.replace(ZAHL, (treffer, g, gz, gn, z, n, vor, bruch, dez, ...rest) => {
    const ort = rest[0];
    if (ort >= grenze || /^\s*%/.test(text.slice(ort + treffer.length))) return treffer;
    const wert = g !== undefined ? Number(g) + gz / gn
      : z !== undefined ? z / n
      : bruch ? Number(vor || 0) + BRUECHE[bruch]
      : Number(dez.replace(",", "."));
    if (!Number.isFinite(wert)) return treffer;
    // Bei "1-2 kg" steht die Einheit erst hinter der zweiten Zahl.
    const danach = text.slice(ort + treffer.length).replace(/^\s*(?:[-–—]|bis)\s*[\d.,/½¼¾⅓⅔⅛ ]+/, "");
    return String(rundeMenge(wert * faktor, danach)).replace(".", ",");
  });
}

/** "4 (geschätzt)" -> { zahl: 4, rest: "" }, "12 Stück" -> { zahl: 12, rest: "Stück" } */
function lesePortionen(text) {
  const m = /^\s*(?:ca\.?\s*)?(\d+(?:[.,]\d+)?)(?:\s*(?:[-–—]|bis)\s*\d+)?\s*(.*)$/i.exec(text || "");
  if (!m) return { zahl: null, rest: "" };
  return {
    zahl: Number(m[1].replace(",", ".")),
    rest: m[2].replace(/\(?\s*geschätzt\s*\)?/i, "").trim(),
  };
}

/** Schritte, in deren Text selbst Mengen stehen - die rechnet niemand um. */
function schritteMitMengen(schritte) {
  const muster = /\d\s*(g|kg|ml|l|el|tl|dosen?|stück|prisen?)\b|[½¼¾⅓⅔⅛]/i;
  return schritte.flatMap((s, i) => (muster.test(s) ? [i + 1] : []));
}

/**
 * Eine von Hand eingegebene Zutat für Mealie zerlegen: "2 EL" + "Olivenöl, mild".
 * Geht die Menge nicht glatt auf ("1 Dose (400 g)", "etwas"), bleibt die Zutat
 * Freitext - so geht in Mealie nichts von der Angabe verloren.
 */
function zerlegeZutat(menge, zutat) {
  const lebensmittel = zutat.split(/[,(]/)[0].trim();
  if (!menge) return { lebensmittel };
  const m = /^(?:ca\.?\s*)?(\d+\s+\d+\/\d+|\d+\/\d+|\d*\s?[½¼¾⅓⅔⅛]|\d+(?:[.,]\d+)?)(?:\s*(?:[-–—]|bis)\s*\d+(?:[.,]\d+)?)?\s*(\p{L}+\.?)?$/iu.exec(menge);
  if (!m) return {};
  const [, zahl, einheit] = m;
  const bruch = /[½¼¾⅓⅔⅛]/.exec(zahl);
  const teile = /^(?:(\d+)\s+)?(\d+)\/(\d+)$/.exec(zahl);
  const anzahl = bruch
    ? Number(zahl.replace(bruch[0], "").trim() || 0) + BRUECHE[bruch[0]]
    : teile
      ? Number(teile[1] || 0) + teile[2] / teile[3]
      : Number(zahl.replace(",", "."));
  return anzahl > 0 ? { anzahl, ...(einheit ? { einheit } : {}), lebensmittel } : {};
}
