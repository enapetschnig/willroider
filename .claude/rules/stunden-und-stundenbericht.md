---
paths:
  - "src/pages/Stunden.tsx"
  - "src/pages/StundenBericht.tsx"
  - "src/pages/StundenBerichteListe.tsx"
  - "src/pages/Stundenauswertung.tsx"
  - "src/pages/HalleErfassung.tsx"
  - "src/components/stunden/**"
  - "src/components/TagBearbeitenDialog.tsx"
  - "src/components/BsbVersendenDialog.tsx"
  - "src/components/StundenberichtErinnernDialog.tsx"
  - "src/hooks/useStunden*.ts"
  - "src/lib/stunden*.ts"
  - "src/lib/zeiterfassung.ts"
  - "src/lib/taggeld.ts"
  - "src/lib/zulagen.ts"
  - "src/lib/bsbPdfHelper.ts"
  - "src/lib/baustellenstundenberichtPdf.ts"
  - "supabase/functions/stundenbericht-versenden/**"
---

# Zeiterfassung & Baustellenstundenbericht (BSB)

## Stunden schreiben (`/stunden`, `/halle`)
- **Kostenstelle Pflicht** (N. Gwenger, 08.10.): Arbeitsstunden (Baustelle/Firma) ohne Baustelle bzw.
  Kostenstelle werden nicht gespeichert — außer Krank, Urlaub, Schlechtwetter, Berufs-/Polierschule.
  Gilt in Stunden, „Tag bearbeiten“ (BSB) und Büro-Korrektur.
- **Firma mit Kostenstelle:** Bei „Firma“ wählt man die Kostenstelle; oben die internen
  „Zimmerei Allgemein (1404899)“ und „Woodwork sonstige Kosten (4760)“ (`baustellen.kategorie = 'intern'`,
  Migration `20261008120000_interne_kostenstellen.sql`), darunter alle Baustellen. Firma heißt **kein Taggeld**.
  Im Bericht: „HMH Skrube (in der Firma)“. `baustelle_id` wird auch bei Firma-Zeilen gespeichert.
- Der Umschalter „Auf der Baustelle / In der Firma“ (05.10.) wurde am 08.10. wieder entfernt;
  Spalte `stunden_taetigkeiten.ort` und ihre Auswertung bleiben. 316 alte Firma-Zeilen ohne KST bleiben so.
- **Fahrtgeld** (B. Sirnitzer, 08.10.): nur „Fahrtgeld (Polier)“ mit Keins / 0,5 / 1,0 / 1,5 Std, keine
  Euro-Beträge, kein manuelles Taggeld. Christoph: Fahrtgeld-Stunden werden nur vermerkt und vom Lohnbüro
  abgerechnet, **zählen nicht zu den Arbeitsstunden**. Spalte `stunden_fahrt.fahrtgeld_stunden`
  (`fahrtgeld_eur` bleibt, wird nicht mehr befüllt).
- **Taggeld** rechnet die App immer automatisch aus den Baustellen-Stunden (Firma-Zeilen zählen nicht).
- **Polier wählt alle Mitarbeiter** (B. Sirnitzer, 08.10.): Wer „für andere erfassen“ hat, bekommt alle
  aktiven Mitarbeiter (eigene Partie oben). Hat jemand schon einen Tag, steht „erfasst“ und er wird
  **nicht überschrieben**. RPC `stunden_tag_vorhanden(datum, ids)` sagt nur Ja/Nein;
  `stunden_tage_select` erlaubt zusätzlich `erfasst_von = auth.uid()`.
- **Zulagen für alle** (E. Winkler, 19.10.): keine Zuteilung = alle aktiven Zulagen; eine bewusste
  Zuteilung durch das Büro bleibt bestehen. Auch in `TagBearbeitenDialog` antippbar.
- **Schmutz- und Abbruchzulage nie für dieselben Stunden** (J. Maurer, 19.11.2026: „Für dieselbe Tätigkeit nur eine
  Zulage … Abbruch Dippelbaum-/Tramdecke samt Beschüttung = 10 % Schmutz, echter Rückbau = 15 % … Doppelabgeltung“).
  Ursache vorher: die Zulagen waren unabhängige Knöpfe, Antippen füllte jede mit den vollen Tagesstunden → 27 Tage im
  Nov. (Samonig Fürnitz) mit beiden. Jetzt `zulagen_typen.ausschluss_gruppe` + `zulagenUeberschneidung()` in
  `lib/zulagen.ts`: beide nur mit Stunden und zusammen ≤ Arbeitsstunden; geprüft in `useSaveStundenTag` VOR dem ersten
  Schreiben (Speichern ist nicht transaktional → keine ablehnenden DB-Trigger). Halle/Tätigkeitsbericht geben
  `zulagenUnveraendert` mit. Die 27 Alt-Tage blieben unverändert (welche Zulage stimmt, entscheidet das Büro).
  **Verschärft am 19.11.2026 abends (Christoph: „nicht mehr beide gleichzeitig auswählbar – Auswahl des einen nimmt das
  andere weg, auch serverseitig/DB absichern“):** kein Aufteilen der Stunden mehr — je Tag nur eine der beiden, Antippen
  (Stunden, Tag bearbeiten, Büro-Korrektur) nimmt die andere weg, Hinweis `SCHMUTZ_ABBRUCH_HINWEIS` unter der Auswahl.
  DB-Trigger `trg_stunden_zulagen_schmutz_abbruch` löscht beim Speichern die andere derselben Gruppe (zuletzt gespeicherte
  gilt, nicht ablehnen). Ausnahme: Tage in `zulagen_ausschluss_altfaelle` (28 Alt-Tage, Sicherung
  `~/roboter/sicherungen/willroider-2026-11-19-zulagen-doppelt/`) — Rückfrage an Maurer als `feedback_kommentare.ist_frage`
  im Wunsch f92eea3d; nach seiner Antwort bereinigen und die Zeilen aus `zulagen_ausschluss_altfaelle` löschen.
- **Vorarbeiterzulage** (19.11.2026) nur für Martin Tripolt: `zulagen_typen.nur_zugeteilt` — erscheint nur bei
  Zuteilung (Mitarbeiter → Erlaubte Zulagen) und zählt NICHT als „bewusste Zuteilung“ (`erlaubteZulagenIds()`); DB-Trigger
  `stunden_zulagen_nur_zugeteilt` lässt sie bei Nicht-Zugeteilten still weg. Nicht auf dem Erschwernis-Zettel.
- Werk-/Hallenstunden lassen sich auf eine Baustelle buchen (28.07.). Halle = Maschinen-Zeiterfassung.
- Mein Tag → „Meine Stunden“: Baustellenname je Tag + Knopf „Ändern“ (`/stunden?datum=JJJJ-MM-TT`),
  solange das Büro den Tag nicht freigegeben hat (B. Sirnitzer, 19.10.).
- Fallstrick: Masken ohne bestimmte Felder müssen beim Speichern den gespeicherten Wert übernehmen
  (Ort, Fahrtgeld), sonst fällt er still zurück.
- **„Ändern“ zeigt alle wie geschrieben** (N. Gwenger, 09.11.2026: „das alles wie geschrieben aufleuchtet und nur
  einzelne Stunden und Baustellen geändert werden können“): `/stunden` lädt die gespeicherten Tage ALLER ausgewählten
  Personen (`ladeStundenTageFuerDatum`) samt km und Zulagen ins Formular. Vorher nur den eigenen Tag — Mitgebuchte
  bekamen die Planungs-Baustelle und, solange Soll/„wer hat schon“ noch luden, 0 Std., und Speichern überschrieb das.
  Vorbelegung aus der Planung erst, wenn Soll, Status und bestehende Tage geladen sind. Eigener Tag nicht mehr auf die
  30-Tage-Liste angewiesen. Fahrtgeld/Anmerkung/Arbeitsbeginn Mitgebuchter bleiben beim Speichern erhalten.
  Fallstrick (10.11.): Query `stunden_tage_fuer_datum` muss bei JEDEM Speichern/Löschen eines Tags mit ungültig
  werden (passiert in `useSaveStundenTag`/`useDeleteStundenTag`) — sonst blieb ein gelöschter Tag im Formular.
  Fallstrick (20.11.2026, Paralleltest): kam der gespeicherte Tag vor der Personenauswahl (Planung) an, hingen die
  Zulagen-Stunden an keiner Person → Anzeige „alle“ statt z. B. 5 h, Speichern hätte den ganzen Tag geschrieben. Das
  Lade-Effect nimmt jetzt `primaryUserId` immer mit in die Personenliste.
- **Tageswechsel: Mannschaft des Tages, nicht die von heute** (J. A. Hallegger, 25.11.2026: „wenn ich … zwischen den Tagen
  wechsle … Mitarbeiter bei mir, die an diesen Tagen nicht bei mir waren … nur, wenn ich aktuell diesen Mitarbeiter bei mir
  habe“). Ursache: im ersten Render nach `setDate` stand noch der Plan des vorigen Tages (`planGeladen` noch true) → die
  Auswahl wurde aus der HEUTIGEN Einteilung gebaut, danach nur ergänzt, und die Vorbelegung lief darauf. Jetzt `planDatum`/
  `planBereit`, Auswahl erst mit Plan + Status DIESES Tages (`auswahlDatum`; Laden Mitgebuchter und Vorbelegung warten
  darauf), dazu alle mit `erfasst_von = ich` an dem Tag; Poliereinsatz-Geplante (Schätzung aus der heutigen Partie) mit
  schon fremd geschriebenem Tag kommen nicht mit. `plan_fuer_tag` unverändert (Mein Tag/Berichte). Test
  `2026-11-25-stunden-tageswechsel-mannschaft` (auch Vorbelegung: alter Stand trug die Tätigkeit von heute ein). Daten: Kronegger
  17.–20.11. nie überschrieben; Hallegger 23.11. Urlaub 8,5 h (angelegt 25.11., eingeteilt Obersteiner) evtl. so entstanden → ihn prüfen lassen.
  Gegenprobe: an **vergangenen Tagen** zählen für Mitgebuchte nur Tagesplanungs-Zeilen (`quelle = 'tagesplanung'`) — Poliereinsatz
  und „Abwesende der eigenen Partie“ rechnen mit der HEUTIGEN `profiles.partie_id` (keine Partie-Historie).

## Baustellenstundenbericht (BSB)
- Nur für **Arbeiter**. Angestellte haben Tätigkeitsbericht (N. Gwenger, 01.10.):
  `stunden_bericht_erzeugen` überspringt `zeiterfassung_typ = 'angestellter'` und `'leasing'`.
- Perioden Teil I = 1.–16., Teil II = 17.–Monatsende; Bericht entsteht am 16. bzw. Monatsletzten abends
  (Cron `bsb-abend`, 18:00), nur für Perioden mit Stunden. Mitarbeiter unterschreibt, Büro bestätigt.
- Auf `/stunden` oben Karte „Meine 14-tägigen Stundenberichte“ (gelb, wenn Unterschrift fehlt).
- **Bestätigen und Senden getrennt** (J. Maurer, 23.10.): „Bestätigen“ (Status `bestaetigt`, RPC
  `stunden_bericht_bestaetigen(p_id, p_unterschrift)` speichert die Büro-Unterschrift) und
  „Ans Büro senden“. Büro-Unterschrift gilt danach im selben Tab weiter (Modul-Variable
  `gemerkteBueroUnterschrift`, nicht gespeichert).
- **Nacheinander prüfen** (22./23.10.): Standard „Alle wartenden (alle Monate)“, älteste Periode zuerst,
  darin alphabetisch (sessionStorage `bsb-pruefen-reihe`). „Bestätigen — weiter“, am Ende
  „Bestätigte ans Büro senden (n)“ in einer Mail. Liste: Monat/Teil oben, Filter, 15 Zeilen eingeklappt,
  ZIP-Download (`lib/zipDownload.ts`).
- **Fahrgeld/Zulagen als Zeilen je Tag** (J. Maurer, 23.10.): `zusatzZeilenJeTag` in
  `stundenAggregation.ts`, unter der Summe — seit 20.11.2026 immer mit Stunden (kein ✓/„x“ mehr).
  Krankheit/Schlechtwetter weiter als Zeilen K/SW.
- **BSB-Ausdruck** (J. Maurer, 02.11.): Holzbau-Logo `public/holzbau-willroider-logo.jpg` (nachgebaut aus dem
  Stadtbaumeister-Logo, ein echtes Holzbau-Logo gab es nirgends), Wochentag unter jeder Tagesnummer, Sonn-/Feiertage
  grau („Fei“), **kein Eintritt** (Daten falsch), kein „Abgabe am 16. …“. „Σ“ druckt jsPDF als „£“ → „Summe“.
- **Schlechtwetter gehört zur Baustelle** (J. Maurer, 02.11.: „SW muss der Baustelle zugewiesen sein mit Adresse“):
  `mitBaustelleArt()` in `zeiterfassungUi.ts` — SW braucht beim Speichern eine Baustelle (vorbelegt mit der des Tages),
  Bericht zeigt „Schlechtwetter – Name, Adresse, PLZ Ort“ mit KST. SW zählt nicht als Arbeitszeit/Taggeld und ist aus
  Baustellen-Stunden (BaustelleDetail, Stundenauswertung, Dashboard) ausgenommen. Alt-Einträge: Sicherung
  `sicherung_20261102_sw_*`.
  Nachgezogen 03.11. (Gegenprobe): auch Halle/Werk-Erfassung (`ArtSection` mit `kategorie="maschine"` zeigt für SW die
  echten Baustellen, nicht die Maschinen; Speichern ohne Baustelle gesperrt) und Handy-Karten im Stundenbericht.
  Neue Erfassungsmasken immer mit prüfen — SW hängt an `mitBaustelleArt`/`fehltKostenstelle`.
- **Zulagen immer mit Stunden, Markierung ab Unterschrift** (J. Maurer, 20.11.2026: „Bei den Zulagen kein Hacken oder Kreuz
  sondern … stunden … ist es ein Zufall das fast bei allen der letzte Tag eine Änderung aufweisst“). Ursache 1: leeres
  Zulagen-Feld („alle“) wurde als `stunden = NULL` gespeichert → BSB zeigte ✓/„x“, Summen/Zettel zählten 0. Jetzt füllt
  `useSaveStundenTag` (und als Netz Trigger `trg_stunden_zulagen_stunden_fuellen`) die Arbeitsstunden (Baustelle+Firma) ein;
  Anzeige über `zulageStunden()` in `lib/zulagen.ts`. Ursache 2: der Snapshot stammte vom Cron (16./Monatsletzter 19:00),
  der letzte Tag wird meist danach geschrieben → „geändert“. Jetzt zieht `stunden_bericht_unterschreiben` den Snapshot neu
  (`stunden_bericht_snapshot()`), vor der Unterschrift zählen neu dazugekommene Tage nicht. Bestand: 9 NULL-Zulagen gefüllt,
  101 Snapshots nachgezogen (Sicherungstabellen `sicherung_20261120_*`). Archivierte PDFs (SharePoint) blieben unverändert.
- **Nie eine Zulage ohne Stunden** (J. Maurer, 20.11.2026, Erschwernis-Zettel Tripolt KW 47: „dann übernimmt er auch das x
  was alles verfällscht“). Ursache: am 20.11. vormittags war nur der BSB umgestellt, `erschwerniszulagePdf.ts` druckte bei
  0 h weiter „x“ (Gesamt 0,00), und eine Zulage auf einem Tag ohne Baustellen-/Firmenstunden blieb ohne Stunden. Jetzt:
  `useSaveStundenTag` lässt Zulagen mit 0 h weg, Trigger `trg_stunden_zulagen_0_stunden_fuellen` speichert sie nicht
  (RETURN NULL, läuft vor dem Schmutz/Abbruch-Ausschluss), der Zettel kennt kein „x“ mehr. Test `2026-11-20-zulagen-zettel-ohne-x`.
- **Nachbearbeiten mit Zulage** (Gegenprobe 21.11.2026): seit „alle“ als Zahl gespeichert wird, blieb eine Ganztags-Zulage
  beim Kürzen des Tages stehen (8 → 6 h, Zulage 8). `zulageStundenBeimSpeichern()` in `lib/zulagen.ts` (zentral in
  `useSaveStundenTag`, gilt für alle Masken): Zulage = alte Arbeitsstunden → neue Arbeitsstunden; nie mehr als der Tag.
  Test `2026-11-21-zulagen-stunden-nachbearbeiten`.
- **Zur nochmaligen Unterschrift zurücksetzen** (J. Maurer, 01.12.2026: „ich muss die möglichkeit haben ihn den Bericht zur
  nochmaligen unterschrift zurück zu setzen damit er falsche stunden selber ändern kann“): Knopf im Stundenbericht (nur Verwaltung,
  ab unterschrieben/bestätigt/versendet) → RPC `stunden_bericht_zur_unterschrift` setzt `offen`, leert Unterschrift/Bestätigung/
  Versand, nimmt den Abschluss (ZA-Buchung) zurück, merkt `zurueckgesetzt_am`. Beim neuen Unterschreiben bleibt der Snapshot der
  ERSTEN Unterschrift → Änderungen des Mitarbeiters gelb („seit der ersten Unterschrift“). Die alte RPC `stunden_bericht_wieder_oeffnen`
  (→ unterschrieben) hat keinen Knopf. Hinweis: vor der Büro-Bestätigung sperrt die DB unterschriebene Tage nicht — über
  „Stunden → Ändern“ kann der Mitarbeiter sie noch ändern (im Bericht selbst nicht); erst die Bestätigung sperrt (`month_locked`).
  Test `2026-12-01-bsb-zur-unterschrift-zuruecksetzen`.
- **Alte Berichte „ohne Unterschrift erledigt“** (J. Maurer, 02.12.2026: „Hier alle alten auf erfüllt setzen ab 1.12 für alle scharf
  schalten“): Spalte `stunden_berichte.erledigt_ohne_unterschrift_am` (Status bleibt `offen` — kein neuer Enum-Wert, alte PWA-Stände
  kennen ihn nicht), keine Bestätigung/ZA-Buchung/Versand/Archiv. Raus aus Warteliste, Dashboard-Karte, „Meine Stundenberichte“, Erinnerung;
  Mitarbeiter kann ihn nicht mehr unterschreiben — auch die RPC `stunden_bericht_unterschreiben` lehnt ihn ab (Gegenprobe 02.12.: anfangs nur Oberfläche). Knopf im Stundenbericht (Verwaltung) „Ohne Unterschrift als erledigt markieren“ /
  „Wieder auf Unterschrift warten“ (RPC `stunden_bericht_erledigt_setzen`). Alle 71 offenen bis 30.11. am 02.12. markiert (Sicherung
  `sicherung_20261202_bsb_alt_erledigt` + `~/roboter/sicherungen/willroider-2026-12-02-bsb-alt-erledigt/`). Neue `offen`-Abfragen: `wartetAufUnterschrift()`
  bzw. `useStundenBerichteList({ ohneErledigte: true })`. Test `2026-12-02-bsb-alte-erledigt-monatsordner`.
  Tägliche Erinnerung (`erinnerungen`, bsb_unterschrift): für zurückgesetzte Berichte zählt `zurueckgesetzt_am` statt `created_at`
  (2 Tage–3 Wochen), sonst fiel ein älterer zurückgesetzter Bericht aus dem Fenster (Gegenprobe 01.12.2026).
- Erinnern an Unterschrift (Glocke, „Alle n erinnern“) → siehe `push-erinnerungen.md`.
- Fehler 29.10. (L. Schuller): `useState` hinter frühem Return → React #310, Seite stürzte für alle ab.
  Hooks immer vor `if (isLoading) return`.
- „Berichte erzeugen“ (`stunden_bericht_erzeugen`) nur `is_admin_role` → Knopf seit 03.11.2026 nur für Verwaltung sichtbar
  (Poliere mit `stunden.bsb.bestaetigen` bekamen „nicht berechtigt“). Supabase-Protokolle mit `application_name=mgmt-api`
  (z. B. „column b.name …“, „TESTERGEBNIS …“) sind eigene Abfragen der KI-Sitzungen, kein App-Fehler.
- Zulagen-Zettel („Aufzeichnung Erschwerniszulage“) und Krankenzettel gehen seit 04.11.2026 mit dem BSB mit → `berichte-archiv.md`.
- **Am Bericht immer Baustelle** (J. Maurer, 02.12.2026: „Bei Krainer Oberrauner und Nicolitsch ist immer Baustelle auf dem Bericht
  einzutragen Ausnahmeregelung“): Schalter `profiles.bsb_firma_als_baustelle` (Verwaltung → Mitarbeiter → bearbeiten, „Am
  Stundenbericht immer Baustelle“), gesetzt für Krainer, Oberrauner und Josef **Nikolic** (einziger Treffer zu „Nicolitsch“). Wirkt nur
  auf Anzeige/PDF: Firma-Stunden auf Baustellen-KST ohne „(in der Firma)“, interne KST (Zimmerei Allgemein/Woodwork) bleiben;
  Taggeld unverändert (Firma = kein Taggeld). Zeilenbildung Seite+PDF jetzt gemeinsam in `baueRasterZeilen()` (`bsbPdfHelper.ts`).
- **Überstunden ansparen/auszahlen** (J. Maurer, 02.12.2026: „… wenn nichts ausgefüllt wird gilt die hausregel ansparren bis 100Std der
  rest wird ausbezahlt“): nur Teil II, Karte „Überstunden (Monatsende)“ (`UeberstundenWahlCard`), RPC `stunden_bericht_ueberstunden_wahl`
  (MA solange offen, Verwaltung bis zur Bestätigung). Beim Bestätigen/Versenden bucht `stunden_bericht_ueberstunden_buchen` nach dem
  Monatsabschluss `za_buchungen art='auszahlung'` (negativ; höchstens ZA-Saldo; Hausregel = Saldo−100) und merkt
  `ueberstunden_ausbezahlt`/`_buchung_id`; `monatsabschluss_oeffnen` (Zurücksetzen/Wieder-öffnen) und Löschen des Berichts nehmen sie
  zurück. Steht am BSB/PDF („Überstunden: …“). Test `2026-12-02-bsb-ueberstunden-wahl-firma-als-baustelle`.
  Offen/bekannt: löscht das Büro die Auszahlungs-Buchung unter ZA-Konten, zeigt der Bericht weiter „ausbezahlt: X h“. Nikolic hatte
  seit Okt. keine Firma-Stunden; „Hundegger K2“ ohne Ziel-Baustelle bleibt eigene Zeile. Ob die drei auch Taggeld bekommen → bei Maurer nachgefragt.
