---
paths:
  - tests/roboter/**
---
# Roboter-Tests (`tests/roboter/`)

- **Laufen parallel** (`tests/roboter/parallel-ok` liegt seit 20.11.2026 → `--workers=4`; Christoph: „halb parallel ist
  schlimmer als einzeln“). Vorher `--workers=1`. Gegen die Testumgebung: `TEST_API_URL/TEST_ANON_KEY/TEST_SERVICE_ROLE_KEY/
  TEST_APP_URL`, `-c tests/roboter/playwright.config.ts`. Ganze Reihe ≈ 2 min mit 4 Workern (03.12.2026: 41 Tests in 1,8 min, alle grün).
- Jeder Test legt eigene Daten an und fasst nur diese an: E-Mail mit Zufallsanhang (`${Date.now()}${Math.random()…}`),
  `stamp` mit Zufallsanteil — **`baustellen.kostenstelle` ist unique**, gleiche Millisekunde in zwei Tests ⇒ 409.
- Nichts Gemeinsames ändern/zählen: `tagesplanung_freigaben` gilt je **Datum für alle** → eigene Zufallstage weit in der
  Zukunft + Aufräumen in `afterEach` (Fehler 20.11.: feste Tage 2031-03-03/04 machten den Test nach dem 1. Lauf rot).
  `zulagen_typen` nur lesen.
- Baustellen-Suche (cmdk) ist **unscharf** (Buchstaben in Reihenfolge): Negativ-Prüfungen nicht mit Ziffern im Namen,
  die zufällig zur gesuchten KST passen.
- Härtetest neuer Tests: `--repeat-each=3 --workers=4` (fand am 20.11. einen echten Ladefehler in `/stunden`).
- App für die Tests mit dem **Dev-Server** starten, nicht `vite preview`: einige Tests laden `/src/lib/*.ts` per `import()`
  (Bericht-PDF, Erschwernis-Zettel) → im Build rot. Bricht `vite` mit `ENOSPC … file watchers` ab:
  `CHOKIDAR_USEPOLLING=1 CHOKIDAR_INTERVAL=5000 npx vite …` (25.11.2026).
- Toast-Texte nur in der Meldungsliste prüfen (`page.getByLabel("Notifications (F8)").getByText(…)`): Radix legt kurz eine
  unsichtbare `aria-live`-Kopie mit gleichem Text an → `page.getByText` ist dann mehrdeutig (Nachtprüfung 04.12.2026).
- **Dev-Server vor der ganzen Reihe vorwärmen** (z. B. eine kurze Datei vorab laufen lassen): kalt mit `CHOKIDAR_USEPOLLING`
  wurden am 05.12.2026 5 von 43 Tests rot (Seite/Knöpfe nicht rechtzeitig da, 2,3 min) – warm sofort 43/43 grün in 41 s, App unverändert.
