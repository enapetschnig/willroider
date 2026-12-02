---
paths:
  - "src/lib/konten.ts"
  - "src/lib/feiertage.ts"
  - "src/lib/urlaubsantrag.ts"
  - "src/hooks/useSollHours*.ts"
  - "src/pages/Kalender.tsx"
  - "src/components/UrlaubAntragDialog.tsx"
  - "src/components/admin/AdminArbeitszeit.tsx"
  - "src/components/admin/AdminEinstellungen.tsx"
  - "src/components/admin/AdminUrlaubsKonten.tsx"
  - "src/components/admin/AdminZaKonten.tsx"
  - "src/components/stunden/zeiterfassungUi.ts"
  - "supabase/functions/_shared/feiertage.ts"
---

# Arbeitszeit, Soll-Stunden, Abwesenheiten

- **Arbeitszeitmodelle** (`profile_konten_settings.arbeitszeitmodell`): `zimmerei_sommer` (Bau-KV lange/kurze
  Woche über `arbeitszeitkalender` soll_mo…soll_so), `fix_40h`, `individuell`, `angestellter` (8,5/5).
  Seit 22.10. kennt SQL `tages_soll` auch `angestellter` (vorher zog ein Urlaubstag im Sommer nur 0,94 Tage ab).
- **Eigenes Wochen-Soll je Person** (J. Maurer, 22.10.): `profile_konten_settings.soll_woche` =
  `{woche:[Mo..So], gerade_kw?:[…]}` — geht dem Modell vor, absolut (ohne Beschäftigungsgrad). Pflege in
  Verwaltung → Arbeitszeit → „Eigenes Wochen-Soll“. Wirkt in TB (RPC `soll_woche_von`), `konten.ts`
  (tagesSoll/periodeSoll), Soll-Hooks, MeineStunden, Stundenauswertung, SQL `tages_soll`.
  Person ohne Einstellungs-Zeile: Modell aus `zeiterfassung_typ`, nicht „zimmerei_sommer“.
- **Köstenberger** (geringfügig): seit 27.10. jede Woche Mo–Mi 2, Do 1,5 = 7,5 h, **kein** Wechsel
  gerade/ungerade KW mehr (J. Maurer: „immer 7,5 Wochenstunden … jede Woche gleich“).
  Migration `20261027110000_soll_woche_koestenberger.sql`. **Ab 01.12.2026 Mo–Do je 5 h = 20 h/Wo** (J. Maurer 30.11.),
  bis 30.11. weiter 7,5 h — Migration `20261130100000_soll_woche_ab_datum.sql`.
- **Wochen-Soll mit Stichtag** (30.11.2026): `soll_woche.ab = [{datum, woche, gerade_kw?}]`, ab `datum` gilt das Muster,
  davor `woche`. Nie einfach `woche` überschreiben, wenn sich das Soll ab einem Datum ändert — sonst rechnen vergangene
  Berichte/Urlaub mit dem neuen Soll. JS `wochenSollAm`/`sollAusWoche`, SQL `soll_woche_am`/`tages_soll`; Verwaltung →
  Arbeitszeit → Mitarbeiter-Einstellungen → Wochen-Soll → „Gilt ab“. Test `tests/roboter/2026-11-30-wochen-soll-ab-datum.spec.ts`.
  Dialog lädt das **heute gültige** Muster samt seinem „Gilt ab“ (Gegenprobe 01.12.: vorher stand nach dem Stichtag das
  Grundmuster drin, Speichern ohne Datum änderte so das alte Soll); „Gilt ab“ leeren lädt das Grundmuster.
- Wochenend-/Feiertagstage werden bei Auswahl und Verschieben übersprungen; Urlaub nur Werktage
  (Christoph, 07/2026: „Nur Werktage wie bisher“). Feiertage: `src/lib/feiertage.ts`
  (Kopie in `supabase/functions/_shared/feiertage.ts` — beide pflegen).
- **Berufsschule** (`tag_status 'berufsschule'`, 30.07.) und **Polierschule** (`'polierschule'`, Code PS,
  Indigo, 12.10.): Christoph „Wie Berufsschule“ — Tag zählt mit Tages-Soll, kein Minus im Zeitausgleich,
  kein Urlaubsabzug, erscheint in Stunden/BSB/Auswertung/Poliereinsatz/Tagesplan als abwesend.
  Neuer Abwesenheitstyp: überall dort ergänzen, wo `berufsschule` vorkommt (`git grep berufsschule`).
  Fallstrick: `ALTER TYPE … ADD VALUE` muss allein committet sein, bevor er benutzt wird.
- **Bundesheer** (`'bundesheer'`, Code BH, olivgrün `#4d7c0f`, C. Pließnig 02.12.2026): Knopf im Abwesenheits-Fenster der
  Jahresplanung, zählt wie Polierschule (Tages-Soll, kein ZA-Minus, kein Urlaubsabzug) — eigene Annahme, Kunde wollte nur den
  Knopf. Migrationen `20261202100000/100100_bundesheer*.sql`. `einsatzplan-pdf` las bis dahin auch Polierschule nicht (nachgezogen).
- Monatsabschluss rechnet für jeden Nicht-Arbeits-Status Tages-Soll (`baustelle`/`firma` → netto).
- **ZA/Überstunden** (Frage M. Granitzer 01.12.2026): es gibt keinen eigenen Status „Zeitausgleich“ — früher aus = echte
  Zeit eintragen, beim BSB-„Bestätigen“ bucht `monatsabschluss_durchfuehren` Ist−Soll (× `za_faktor`) aufs ZA-Konto
  (Plus wird gesammelt, ganzer Tag ohne Eintrag = minus Tages-Soll). Auszahlung nur als Büro-Buchung (`za_buchungen.art='auszahlung'`,
  Verwaltung → ZA-Konten); ob ausbezahlt wird, entscheidet die Firma.
  **Seit 02.12.2026 (J. Maurer):** MA wählt am BSB Teil II ansparen/auszahlen (h); ohne Wahl Hausregel ZA bis 100 h, Rest wird
  beim Bestätigen automatisch als `auszahlung` gebucht → `stunden-und-stundenbericht.md`. Saldo auf Mein Tag für MA seit 14.07. ausgeblendet (`ZEITKONTEN_SICHTBAR`).
- Urlaub: genehmigter Urlaub lässt sich löschen, Konto wird gutgeschrieben (J. Maurer, 31.08./01.09.);
  „Zeitraum ändern“ passt Antrag und Tageszahl an. Genehmigen mit Recht `urlaub.genehmigen`.
- Stundenweise Abwesenheit/Krankheit möglich (31.08./13.08.).
- Sichtbarkeit von Abwesenheiten → `planung-tagesplan.md` (Recht `arbeitsplanung.abwesenheiten`).
