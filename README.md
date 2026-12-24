# 🍲 Rezeptdatenbank

Rezept-Links von **YouTube, Instagram, TikTok und Food-Blogs** per Teilen-Menü aufs
iPhone-Icon tippen — oder eine **Kochbuchseite abfotografieren**. Transkribieren,
strukturieren, fertig in deiner **Notion-Rezept-Datenbank**.

Läuft auf deinem eigenen Proxmox. **Laufende Kosten: 0 €.**

```
iPhone: Teilen (TikTok/Insta/YouTube)      iPhone: Kamera / Fotos
            │  POST /api/jobs { url }             │  POST /api/jobs/foto
            ▼                                     ▼
   Fastify + Worker + SQLite   (ein Docker-Container)
            │                                     │
   1. yt-dlp        → Titel, Beschreibung,   1. Gemini Vision → abschreiben
                      Untertitel                             und einordnen
   2. Gratis-Text?  → reicht das schon?
   3. faster-whisper → lokal, kostenlos
            │                                     │
            └──────────────┬──────────────────────┘
                           ▼
   4. Gemini Flash  → dein Prompt → strukturiertes Rezept
   5. Notion        → Seite anlegen oder bestehende aktualisieren
                           ▼
                 Rezept-Karte in Notion
```

Ab Schritt 4 ist beides derselbe Weg: gleicher Prompt, gleiches Schema, gleiche
Spalten-Zuordnung.

## Was daraus in Notion entsteht

Genau die sechs Felder deines Prompts:

| | |
|---|---|
| **Titel** | Gerichtname mit Koch-Emoji — das Emoji wird auch das Seiten-Icon |
| **Tags** | 3–5 Schlagworte, abgeglichen gegen deine vorhandenen Optionen |
| **Zubereitungszeit** | als Text oder Minuten, je nach Spaltentyp |
| **Zutaten** | als **echte Notion-Checkboxen** zum Abhaken beim Einkaufen, nach Gruppen gegliedert |
| **Zubereitung** | nummerierte Liste |
| **Pro-Tipp** | als 💡-Callout |

Dazu die Quelle als Link und das Original-Transkript in einem zugeklappten Block —
falls die KI mal etwas falsch verstanden hat.

## Der Trick: transkribieren ist meistens unnötig

Whisper ist der langsamste Schritt. Deshalb wird zuerst geprüft, ob es schon
brauchbaren Text gibt:

- **YouTube** liefert Untertitel bzw. Auto-Captions — kostenlos und sofort
- **TikTok / Instagram** haben das Rezept oft komplett in der Caption
- **Food-Blogs** betten fast immer `schema.org/Recipe` als JSON-LD ein — fertig
  strukturierte Daten, ganz ohne Ratespiel

Erst wenn davon nichts Verwertbares übrig bleibt, läuft faster-whisper an — mit
`small` und int8 etwa siebenfache Echtzeit, ein 10-Minuten-Video also in gut
80 Sekunden.

### Was als „verwertbar" gilt

Hier steckt der Haken: Eine Videobeschreibung enthält oft **nur die Zutatenliste**.
Mengen ohne Anleitung sind aber ein Einkaufszettel, kein Rezept. Ein Text wird
deshalb nur übernommen, wenn er zwei unabhängige Dinge zeigt:

| Signal | Woran erkannt |
| --- | --- |
| **Mengen** | Zahl plus Einheit — `500 g`, `350 ml`, `2 EL`, `1 Bund` |
| **Zubereitung** | Arbeitsschritte — `verkneten`, `gehen lassen`, `ausrollen`, `anbraten`, `backen` … |

Mindestens **zwei Zubereitungsschritte** sind Pflicht, sonst ist es keine Anleitung
(ein einzelnes Verb steht auch mal in der Zutatenliste — „Salz zum Abschmecken").
Dazu entweder zwei Mengenangaben oder insgesamt vier Schritte. Und der Text muss
`FREE_TEXT_MIN_CHARS` erreichen.

Fällt eine Quelle durch, steht der Grund mit Zahlen im Log:

```
[extraktion] Videobeschreibung verworfen: kein Rezept erkennbar (9 Mengen, 0 Zubereitungsschritte)
```

Danach wird transkribiert — denn genau dann steht das Rezept im Ton, nicht im Text.
Untertitel und Beschreibung behalten dabei ihren Vorrang; sie müssen nur wirklich
ein Rezept enthalten.

## Schnellstart

Auf dem Proxmox (LXC oder VM mit Docker):

```bash
git clone <dein-repo> rezepte && cd rezepte
bash setup.sh
```

Das Skript fragt die drei Zugangsdaten ab und **prüft jede einzeln gegen die echte
API**, bevor irgendetwas startet — du merkst also sofort, wenn das Notion-Token nicht
freigegeben ist, statt erst beim ersten Rezept. Danach erzeugt es das Zugriffs-Token,
baut den Container, startet ihn und liest deine Notion-Spalten aus.

Am Ende steht dort die Adresse und das Token. Fertig.

<details>
<summary>Lieber von Hand?</summary>

```bash
cp .env.example .env
openssl rand -hex 32        # als APP_TOKEN eintragen
nano .env                   # NOTION_TOKEN, NOTION_DATABASE_ID, GEMINI_API_KEY

docker compose up -d --build
docker compose exec app npx tsx scripts/inspect-notion-db.ts
```
</details>

Dann `http://<server-ip>:3000` im Browser öffnen. Unter
`http://<server-ip>:3000/setup` stehen die fertigen Werte für den iPhone-Kurzbefehl
zum Kopieren — mit deiner echten Adresse und deinem Token bereits eingesetzt.

### Was du dafür brauchst

| | Wo | Kosten |
|---|---|---|
| Notion-Integration-Token | [notion.so/profile/integrations](https://www.notion.so/profile/integrations) | — |
| Notion-Datenbank-ID | aus der URL deiner Datenbank | — |
| Gemini-API-Key | [aistudio.google.com](https://aistudio.google.com) → *Get API key* | kostenlos, ohne Kreditkarte |
| `cookies.txt` *(optional)* | für Instagram, als heikel markierte TikTok-Videos und gesperrtes YouTube | — |

Details: [`docs/notion.md`](docs/notion.md)

## Einrichtung

| Schritt | Anleitung |
|---|---|
| Alles in einem Rutsch | `bash setup.sh` |
| Container auf Proxmox aufsetzen | [`docs/proxmox.md`](docs/proxmox.md) |
| Notion verbinden und Spalten zuordnen | [`docs/notion.md`](docs/notion.md) |
| Kurzbefehl fürs Teilen-Menü bauen | [`docs/ios-shortcut.md`](docs/ios-shortcut.md) |
| VPN so einstellen, dass sie anbleiben kann | [`docs/vpn-zugriff.md`](docs/vpn-zugriff.md) |
| HTTPS über Tailscale *(optional)* | [`docs/tailscale.md`](docs/tailscale.md) |
| Cookies hinterlegen (Instagram, TikTok, YouTube) | [`docs/cookies.md`](docs/cookies.md) |

## Pinterest

Ein Pinterest-Pin **enthält kein Rezept** — er ist ein Bild, ein Satz Beschreibung
und ein Link auf die Seite, wo das Rezept tatsächlich steht. Wird ein Pin geteilt,
löst die App ihn deshalb erst auf und verarbeitet die verlinkte Seite.

Findet sich dort kein Verweis, bricht der Job mit einem Hinweis ab, statt aus der
Pin-Überschrift eine Karte zu bauen, die nach Rezept aussieht und keines ist.

## Unvollständige Quellen

Vor dem Schreiben nach Notion wird geprüft, ob überhaupt ein brauchbares Rezept
herauskam. Abgelehnt wird, was offensichtlich keines ist:

- die Anleitung besteht aus einem einzigen Schritt
- weniger als drei Zutaten
- keine einzige Mengenangabe (außer bei sechs oder mehr Zutaten — manche Rezepte
  sind bewusst ungefähr gehalten)

Das Modell antwortet auch auf eine dünne Vorlage pflichtschuldig im richtigen
Format. Ein formal gültiges, aber leeres Rezept ist in der Datenbank schlimmer als
gar kein Eintrag: Es sieht aus wie ein Ergebnis.

## Denselben Link zweimal erfassen

Passiert nichts Schlimmes: Vor dem Anlegen wird nach einer Seite mit derselben
Quell-URL gesucht. Gibt es sie, wird sie **aktualisiert** statt eine zweite
anzulegen — Eigenschaften und Seiteninhalt werden neu geschrieben.

Nicht angetastet werden dabei:

- **Status** — wird nur beim Anlegen gesetzt. Ein auf *Perfektioniert* stehendes
  Rezept fällt durch einen erneuten Import nicht auf Anfang zurück.
- **Bewertung** — wird grundsätzlich nie geschrieben.
- **Titelbild** — nur, wenn tatsächlich ein neues entstanden ist.

Damit das greift, werden verschiedene Schreibweisen derselben Seite auf eine Form
gebracht: `youtu.be/ABC`, `youtube.com/watch?v=ABC`, `m.youtube.com/...` und
`youtube.com/shorts/ABC` gelten als dasselbe Video, ein abschließender Schrägstrich
spielt keine Rolle. Kurzlinks wie `vm.tiktok.com/XYZ` löst yt-dlp beim Abruf auf —
in Notion landet dann die vollständige Adresse.

Bei YouTube, Instagram, TikTok, Pinterest und Facebook werden **alle** Query-Parameter
verworfen bis auf die, die das Video benennen (`?v=` bei YouTube). Diese Dienste hängen
beim Teilen laufend neue Kennungen an — Instagram etwa `stkn`, das bei jedem Teilen
anders lautet. Eine Liste bekannter Störenfriede müsste man jedem neuen hinterherpflegen;
eine Erlaubnisliste nicht. Bei allen anderen Seiten wird nur entfernt, was bekannt als
Tracking gilt — dort kann ein Parameter wie `?seite=2` inhaltlich wichtig sein.

> Voraussetzung ist eine Spalte für die Quelle (bei dir `URL`). Ohne sie kann derselbe
> Link nicht wiedererkannt werden und jeder Lauf legt eine neue Seite an.

## Rezept diktieren

Sprechen statt tippen — in der Web-App unter **🎙️ Rezept diktieren** oder per Siri
(**„Hey Siri, Rezept diktieren"**, Einrichtung in [`docs/ios-shortcut.md`](docs/ios-shortcut.md)).

- Ein **kurzer Wunsch** („mach mir was aus Kartoffeln und Schnitzel für vier") wird
  zu einem ganzen Rezept. Oben auf der Seite steht dann, dass es frei entwickelt ist.
- Ein **ausführliches Diktat** mit Mengen und Schritten wird übernommen und nur in
  den Lücken ergänzt — jede Ergänzung ist mit „(ergänzt)" markiert.
- Füllwörter, Versprecher und Selbstkorrekturen („nee, doch lieber 300 Gramm")
  bereinigt die KI.

| Weg | Braucht HTTPS? |
|---|---|
| Textfeld + **Mikrofon auf der iPhone-Tastatur** | nein |
| Siri-Kurzbefehl „Text diktieren" | nein |
| **Sprachmemo hochladen** — schreibt der Server mit Whisper ab | nein |
| **Aufnehmen** direkt in der Web-App | ja — Browser geben das Mikrofon nur über HTTPS frei (Tailscale). Über `http://` blendet die App den Knopf aus. |

Die Audiodatei wird nach dem Abschreiben gelöscht; der Text bleibt im Verlauf, und
„Erneut versuchen" braucht nur ihn.

## Mealie

Zusätzlich oder statt Notion schreibt die App jedes Rezept nach
[Mealie](https://mealie.io) — mit Wochenplan, Einkaufsliste, Kochmodus und über
[Mealie Atelier](https://github.com/mealie-atelier/mealie-atelier-cards) auch ins
Home-Assistant-Dashboard und nach Bring!. **Einrichtung Schritt für Schritt:
[`docs/mealie.md`](docs/mealie.md).**

Zwei Zeilen in der `.env` schalten es ein:

```
MEALIE_URL=http://192.168.2.227:9925
MEALIE_API_TOKEN=…
```

| | Wie es nach Mealie kommt |
|---|---|
| Zutaten | **zerlegt** in Menge, Einheit und Lebensmittel — das macht Gemini gleich beim Erstellen. Nur so fasst Mealies Einkaufsliste „200 g Mehl" und „100 g Mehl" zu einer Zeile zusammen, und nur so klappt die Portionsumrechnung. Fehlende Lebensmittel und Einheiten legt die App in Mealie an. |
| Gruppen („Für den Teig") | Überschrift am ersten Eintrag der Gruppe |
| Schritte | mit den Zutaten verknüpft, die sie verwenden — Mealies Kochmodus zeigt sie samt Menge neben dem Schritt und rechnet beim Ändern der Portionen mit. In Notion steht dieselbe Angabe grau unter dem Schritt („↳ 200 g Mehl · 2 Eier“). |
| Tags | fehlende werden angelegt — Mealie würde sie sonst stillschweigend verwerfen |
| Küche | Kategorie |
| Pro-Tipp, KI-Hinweis | Notizen |
| Status „Ausprobieren" | Tag, nur beim Anlegen. Entfernst du ihn in Mealie, kommt er bei einem erneuten Import nicht zurück. |
| Eigene Tags in Mealie | bleiben bei einem erneuten Import erhalten |
| Titelbild | dasselbe wie in Notion, nur einmal abgerufen |

**Notion und Mealie sind unabhängig.** Fällt eines aus, landet das Rezept trotzdem
im anderen. Der Verlauf zeigt dann „⚠️ fehlt in Mealie", und **In Mealie
nachtragen** schreibt das fertige Rezept dorthin — ohne neue KI-Anfrage und ohne
das andere Ziel anzufassen.

Wochenplan, Einkauf und Kochen laufen in Mealie und Home Assistant. Die Web-App
zeigt nur die Erfassung; ihre Ansichten `…/#wochenplan`, `…/#einkauf` und
`…/#kochen` sind weiter direkt verlinkbar — etwa aus der Sonntags-Erinnerung
(Beispiel in `docs/mealie.md`).

Den Bestand übernimmt `npm run migrate:mealie` (erst Probelauf, dann mit
`-- --ausfuehren`). Mit `NOTION_ENABLED=false` geht später alles nur noch nach
Mealie.

## Prüfen, Doppelte, Vorlieben

- **Bitte prüfen** — hat die KI etwas geschätzt, ergänzt oder nicht lesen können, steht
  es im Verlauf. „Passt so" oder Speichern räumt den Hinweis weg.
- **Hast du schon?** — steht in Mealie ein sehr ähnliches Rezept, fragt die App nach:
  beide behalten, das alte ersetzen (Bewertung und Wochenplan bleiben) oder das neue
  verwerfen. Bis dahin sind beide gespeichert.
- **Vorlieben** — unter *Einstellungen*, etwa „Immer für 4 Personen". Jederzeit zu ändern,
  gilt ab dem nächsten neuen Rezept. Was dafür geändert wurde, steht am Rezept.
- **Mehrere Links** — einfach untereinander einfügen, bis zu 50.
- **Eigenes Foto** — im Rezept als neues Titelbild für Mealie hochladen.

## Abfotografierte Rezepte

Kochbuchseite, Zeitschrift, handschriftliche Karte, Bildschirmfoto — in der Web-App
unter **Foto**. Auch **PDFs** gehen: Jede Seite wird wie ein Foto gelesen.

**Du musst nicht vorsortieren.** Fotografiere der Reihe nach und lade alles auf
einmal hoch — bis zu `MAX_PHOTOS_PER_JOB` Bilder, standardmäßig 60. Die Aufteilung
macht die Leseschicht:

- Stehen **zwei Rezepte auf einer Seite**, werden daraus zwei Einträge.
- Zieht sich **ein Rezept über zwei Seiten**, wird es wieder zusammengefügt.
- **Vorwort, Register und Buchdeckel** werden übergangen, statt den Lauf abzubrechen.

Aus einem Stapel mit mehreren Rezepten entstehen **eigenständige Jobs**: jeder mit
eigener Notion-Seite, eigenem Eintrag im Verlauf und eigener Korrekturansicht. Der
Stapel selbst bleibt als Sammeleintrag stehen (`12 Fotos → 7 Rezepte`); löschst du
ihn, gehen die Einträge der Rezepte mit — die Notion-Seiten bleiben.

Die Bilder werden **im Browser verkleinert**, bevor sie hochgeladen werden (lange
Kante 1800 px, JPEG). Ein iPhone-Foto schrumpft damit von rund 3 MB auf gut 300 kB —
über die VPN macht das den Unterschied zwischen „gleich da" und „lädt noch".

### Warum blockweise gelesen wird

Die Bilder gehen nicht alle in einer Anfrage ans Modell, sondern in Blöcken von
`VISION_CHUNK_SIZE` (Standard 4). Dreißig Seiten auf einmal bringt jedes Modell dazu,
Rezepte zusammenzuziehen oder zu überspringen.

Damit ein Rezept an der Blockgrenze nicht in zwei Hälften zerfällt, meldet jeder
Block, ob ein Rezept **vorher begonnen hat** oder **weitergeht**. Nur wenn beide
Seiten das sagen, werden sie zusammengenäht — ein einseitiges Signal reicht nicht,
sonst verschmölzen zwei unabhängige Rezepte.

### Abtippen oder ergänzen?

Die Vision-Stufe liest nicht nur, sie beurteilt auch, **was** sie da vor sich hat.
Danach richtet sich, wie streng gearbeitet wird:

| Was auf dem Foto ist | Was passiert | Kennzeichnung in Notion |
|---|---|---|
| Vollständiges Rezept | Wird **1:1 abgetippt**. Es gilt dieselbe Regel wie bei Videos: nichts erfinden, keine Menge raten. | keine — alles stammt aus der Vorlage |
| Rezept mit Lücken (abgeschnittene Seite, fehlende Backtemperatur, nur Zutaten) | Vorhandenes bleibt **unverändert**, nur die Lücken werden gefüllt. | jede Ergänzung mit `(ergänzt)`, dazu ein Hinweis oben auf der Seite |
| Nur das fertige Gericht, kein Text | Die KI entwickelt ein passendes Rezept dazu. | alle Mengen mit `(geschätzt)`, deutlicher Hinweis oben |
| Buchdeckel, Inhaltsverzeichnis, unleserlich | Job bricht ab mit einem Hinweis zum Licht und zur gewölbten Seite. | — |

So steht in der Datenbank immer, worauf ein Rezept beruht. Ein abgetipptes
Kochbuchrezept und eines, das die KI sich ausgedacht hat, sind auf einen Blick
auseinanderzuhalten — auch in einem Jahr noch.

### Titelbild aus dem Foto

Zeigt eines der Bilder das **fertige Gericht** (nicht eine bedruckte Seite mit einem
Foto darauf), wird genau dieses Bild das Titelbild der Notion-Seite. Das entscheidet
dieselbe Anfrage, die auch den Text liest — es kostet also keine zusätzliche.

### Was mit den Bildern passiert

Sie liegen unter `data/uploads/<job-id>/` — aber **nur so lange sie gebraucht
werden**:

| Wann | Was passiert |
|---|---|
| Rezept steht in Notion | Bilder werden **gelöscht**. Das Titelbild liegt dann ohnehin bei Notion. |
| Job fehlgeschlagen | Bilder **bleiben**, damit „Erneut versuchen" ohne neues Fotografieren geht. |
| Stapel mit mehreren Rezepten | Bilder bleiben, bis **alle** Rezepte daraus durch sind — wer zuerst fertig ist, nimmt sie den anderen nicht weg. |
| Nach `PHOTO_RETENTION_DAYS` | Reste werden beim Start weggeräumt (Standard 14 Tage, `0` = nie). |
| Eintrag gelöscht | Bilder gehen mit. |

So wächst der Datenordner nicht still vor sich hin. Beim Start steht im Log, wie viel
dort liegt:

```
[uploads] 4.2 MB in 3 Ordner(n).
```

Dasselbe zeigt `/api/health` unter `uploads`.

Willst du die Bilder behalten, setze `DELETE_PHOTOS_AFTER_SUCCESS=false`. Dann greift
nur noch die Aufbewahrungsfrist.

> Nach dem Löschen ist **„Erneut versuchen"** für dieses Rezept nicht mehr möglich —
> die Web-App blendet den Knopf dann aus und sagt warum. Das **Rezept** kannst du
> weiterhin bearbeiten und erneut nach Notion schreiben; dafür braucht es die Bilder
> nicht.

> **Ohne `GEMINI_API_KEY`** gibt es keine Foto-Funktion — die Karte wird dann in der
> Web-App gar nicht erst angezeigt, statt dass der Fehler erst nach dem Hochladen
> kommt.

## Titelbild

Gesteuert über `COVER_SOURCE`:

| Wert | Woher das Bild kommt |
|---|---|
| **`thumbnail`** *(Standard)* | Bei Fotos: dein eigenes Bild des Gerichts. Sonst das Vorschaubild des Videos, bei Blogs das Bild aus `schema.org/Recipe`, sonst `og:image`. Kostenlos, zeigt das Gericht aus genau diesem Rezept. |
| `ai` | Erzeugtes Bild nach [`prompts/cover.de.md`](prompts/cover.de.md). **Kostenpflichtig** — siehe unten. |
| `thumbnail+ai` | Vorschaubild, und nur wenn keines vorhanden ist, ein erzeugtes. |
| `none` | Kein Titelbild. |

Das Bild wird zu Notion **hochgeladen**, nicht verlinkt. CDN-Adressen von TikTok und
Instagram sind signiert und laufen ab — als hochgeladene Datei gehört es dauerhaft
zur Seite.

Bei einem erneuten Erfassen desselben Links wird ein vorhandenes Titelbild nur
überschrieben, wenn tatsächlich ein neues entstanden ist. Ein selbst gesetztes
bleibt also bestehen.

Schlägt etwas fehl — kein Vorschaubild, Abruf klemmt, Upload scheitert — landet das
Rezept trotzdem in Notion, nur ohne Bild.

> **Zu `ai`:** Die freie Gemini-Stufe sieht für Bildmodelle kein Kontingent vor. Die
> API antwortet mit `429` und `limit: 0` — das ist kein aufgebrauchtes Kontingent,
> sondern gar keines. Dafür muss in der Google-Cloud-Konsole die Abrechnung aktiv
> sein. Abgesehen davon zeigt ein erzeugtes Bild ein plausibles, aber erfundenes
> Gericht; für ein Rezeptbuch ist das Vorschaubild der Quelle meist die bessere Wahl.

## Der Prompt gehört dir

[`prompts/recipe.de.md`](prompts/recipe.de.md) enthält deinen Prompt im Wortlaut.
Die Datei wird **bei jedem Rezept frisch gelesen** — Änderungen wirken sofort beim
nächsten Durchlauf, ohne Neustart.

Zum Ausprobieren einer Änderung:

```bash
npm run recipe -- "https://www.youtube.com/watch?v=..." --dry-run
```

Das zeigt das fertige Rezept im Terminal, ohne etwas nach Notion zu schreiben.

## Bedienung

**Vom iPhone:** Teilen-Menü → Kurzbefehl. Oder die Web-App vom Home-Screen, dort
siehst du auch den Verlauf und kannst Rezepte vor dem Speichern korrigieren.

**Von der Kommandozeile:**

```bash
npm run recipe -- <url>              # nach Notion schreiben
npm run recipe -- <url> --dry-run    # nur anzeigen
npm run inspect:notion               # Datenbank-Schema prüfen
npm run models                       # verfügbare Gemini-Modelle auflisten
```

### Wenn TikTok fehlschlägt

TikTok lässt nur Anfragen durch, die den TLS-Fingerabdruck eines echten Browsers
vorweisen. Prüfen:

```bash
curl -s localhost:3000/api/health
```

Steht dort `"impersonation": false`, fehlt die Bibliothek `curl_cffi` — dann das
Image neu bauen (`docker compose build --no-cache`). Im Image ist sie über
`yt-dlp[default,curl-cffi]` enthalten.

Bleibt es dabei, ist der Extraktor veraltet. TikTok ändert seine Seite häufig;
Korrekturen erscheinen zuerst im nächtlichen Kanal — deshalb ist `YTDLP_CHANNEL`
standardmäßig `nightly`. Der stabile Kanal hinkt Wochen hinterher.

> Nicht über `yt-dlp -U` aktualisieren: Bei einer pip-Installation prüft das zwar
> die GitHub-Releases, ersetzt sich aber nicht selbst und meldet fälschlich
> „up to date". Die App aktualisiert deshalb über pip.

### Wenn YouTube „429 Too Many Requests" meldet

YouTube drosselt seinen Untertitel-Endpunkt streng. Deshalb wird **genau eine**
Spur angefragt, ausgewählt aus dem, was die Metadaten tatsächlich anbieten — nicht
mehrere Sprachvarianten auf Verdacht.

Bei automatischen Untertiteln hat die Originalspur Vorrang (`de-orig` vor `de`):
YouTube bietet Hunderte Übersetzungsziele an, und das schlichte `de` eines deutschen
Videos kann eine Rückübersetzung sein — Maschine auf Maschine.

Kommt der 429 trotzdem, hilft Abwarten oder eine `cookies.txt` (`docs/cookies.md`).
Eine angemeldete Sitzung wird deutlich großzügiger behandelt.

### Wenn YouTube keine Untertitel liefert

Dann dauert jedes Video unnötig lang, weil statt der Untertitel die Transkription
anläuft. Prüfen:

```bash
curl -s localhost:3000/api/health
```

Steht dort `"jsRuntime": false`, fehlt die JavaScript-Laufzeit. YouTube verlangt für
seine Untertitel einen Token, den nur yt-dlps Challenge-Löser errechnen kann — und
der braucht Deno. Ohne ihn bleiben Titel und Beschreibung abrufbar, die Untertitel
nicht; der Fehler sieht dann aus, als hätte das Video schlicht keine.

Im Image ist sie über `yt-dlp[default,curl-cffi,deno]` enthalten. Fehlt sie, das
Image neu bauen:

```bash
docker compose build --no-cache && docker compose up -d
```

### Wenn ein Modell „nicht verfügbar" ist

Google zieht Modelle nach einiger Zeit zurück. `npm run models` zeigt, was dein Key
aktuell kennt — von dort einen Namen nach `GEMINI_MODEL` beziehungsweise
`GEMINI_FALLBACK_MODEL` übernehmen.

Scheitert nur das Ausweichmodell, nennt die Fehlermeldung trotzdem das Problem des
Hauptmodells zuerst: Ein zurückgezogenes Ausweichmodell ist eine eigene Information,
aber nicht die, nach der man beim Suchen greifen sollte.

### Wenn Gemini mit HTTP 503 antwortet

Das Modell ist vorübergehend überlastet. Die App wiederholt den Aufruf bis zu
viermal mit wachsender Wartezeit (3 s, 8 s, 20 s, 40 s) und wechselt danach auf
`GEMINI_FALLBACK_MODEL`, falls gesetzt.

Passiert es häufig, liegt es meist am Modellnamen: Die **`-latest`-Aliase zeigen auf
experimentelle Modelle** mit engeren Limits und ohne zugesicherte Verfügbarkeit.
`npm run models` listet auf, was dein Key kennt — trag von dort ein stabiles Modell
als `GEMINI_MODEL` ein.

## Konfiguration

Alles über die `.env`, Vorlage in [`.env.example`](.env.example). Die wichtigsten:

| Variable | Standard | Bedeutung |
|---|---|---|
| `APP_TOKEN` | — | Zugriffsschutz für API und Web-App |
| `TRANSCRIBE_PROVIDER` | `local` | `local` (faster-whisper) oder `gemini` |
| `WHISPER_MODEL` | `small` | `tiny`/`base`/`small`/`medium` — Tempo gegen Qualität |
| `FREE_TEXT_MIN_CHARS` | `600` | ab wann vorhandener Text als ausreichend gilt (darunter wird transkribiert) |
| `TAGS_WITH_HASH` | `false` | Tags mit führendem `#` speichern |
| `NEW_RECIPE_STATUS` | — | Status für neu erfasste Rezepte (nur beim Anlegen) |
| `GEMINI_MODEL` | `gemini-3.5-flash` | Modell für die Rezept-Extraktion |
| `GEMINI_FALLBACK_MODEL` | `gemini-3.6-flash` | Ausweichmodell bei Überlastung |
| `GEMINI_TRANSCRIBE_MODEL` | `gemini-3.5-transcribe` | nur bei `TRANSCRIBE_PROVIDER=gemini` |
| `MEALIE_URL` | *(leer)* | Adresse von Mealie mit Port, z.B. `http://192.168.2.227:9925` — nicht `localhost` |
| `MEALIE_API_TOKEN` | *(leer)* | API-Token aus Mealie (Profil → API-Token) |
| `MEALIE_SHOPPING_LIST` | `Wocheneinkauf` | Mealie-Liste für freigegebene Zutaten — die Quelle der Bring!-Regel |
| `STAPLES` | `Salz,Pfeffer,…` | Grundausstattung, beim Einkauf vorab abgewählt (nur Zutaten ohne Lebensmittel-Zuordnung) |
| `NOTION_ENABLED` | `true` | `false` = nur noch Mealie; Notion-Token und -ID sind dann nicht mehr nötig |
| `COVER_SOURCE` | `thumbnail` | `thumbnail`, `ai`, `thumbnail+ai` oder `none` |
| `MAX_PHOTOS_PER_JOB` | `60` | wie viele Bilder auf einmal hochgeladen werden dürfen |
| `VISION_CHUNK_SIZE` | `4` | wie viele Bilder pro Leseanfrage ans Modell gehen |
| `DELETE_PHOTOS_AFTER_SUCCESS` | `true` | Bilder löschen, sobald das Rezept in Notion steht |
| `PHOTO_RETENTION_DAYS` | `14` | nach wie vielen Tagen liegengebliebene Bilder verschwinden (`0` = nie) |
| `MAX_PHOTO_BYTES` | `12582912` | Obergrenze je Bild (12 MB); die Web-App verkleinert ohnehin vorher |
| `VISION_MODEL` | *(leer)* | eigenes Modell zum Lesen der Fotos; leer = `GEMINI_MODEL` |
| `IMAGE_MODEL` | — | Bildmodell für `ai` (`npm run models` zeigt die Namen) |
| `YTDLP_AUTO_UPDATE` | `true` | yt-dlp beim Start aktualisieren |
| `YTDLP_CHANNEL` | `nightly` | `nightly` oder `stable` — siehe unten |

## Entwicklung

```bash
npm install
npm run dev          # mit Auto-Reload
npm test             # 79 Tests, alle ohne Netzwerk
npm run typecheck
```

Die Tests decken die Teile ab, an denen es erfahrungsgemäß bricht: den VTT-Parser
(inklusive der berüchtigten Duplikat-Zeilen der YouTube-Auto-Captions), die
JSON-LD-Extraktion, die Zuordnung auf Notion-Spaltentypen und den Tag-Abgleich.

## Aufbau

```
src/
  server.ts          Fastify: API + Web-App
  extract/           yt-dlp, VTT-Parser, JSON-LD, Seitentext, Foto-Vision
  transcribe/        faster-whisper (lokal) | Gemini
  llm/               Prompt-Aufbau, Gemini, Rezept-Schema
  notion/            Client, Spalten-Zuordnung, Blöcke, Upsert
  mealie/            Client, Zuordnung, Anlegen/Aktualisieren, Wochenplan, Einkauf
  targets.ts         schreibt in Notion und/oder Mealie, unabhängig voneinander
  migrate/           Notion-Seiten zurücklesen (für die Übernahme)
  jobs/              SQLite-Queue, Worker, Pipeline, Foto-Ablage
  web/               PWA ohne Build-Schritt (app.js, kitchen.js)
prompts/recipe.de.md ► dein Prompt
config/              notion-mapping.json, cookies.txt, ts-serve.json
```

Bewusst **kein Redis und kein BullMQ**: Bei ein paar Rezepten am Tag reicht eine
SQLite-gestützte Queue im selben Prozess. Ein zweiter Dienst wäre hier reiner
Betriebsaufwand ohne Gegenwert.

## Lizenz

[MIT](LICENSE) — nutzen, ändern und weitergeben ist ausdrücklich erlaubt, samt
Haftungsausschluss.

Im Repository stecken **keine Zugangsdaten**. Die `.env` mit Notion-Token,
Gemini-Key und `APP_TOKEN` ist durch `.gitignore` ausgeschlossen und entsteht erst
lokal durch `setup.sh`; dasselbe gilt für `config/cookies.txt` und
`config/notion-mapping.json`. Wer das Projekt nachbaut, braucht durchweg eigene
Zugänge und eine eigene Notion-Datenbank.
