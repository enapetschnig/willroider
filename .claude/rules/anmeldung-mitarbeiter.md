---
paths:
  - "src/pages/Auth.tsx"
  - "src/pages/RegistrierungBestaetigung.tsx"
  - "src/pages/Mitarbeiter.tsx"
  - "src/pages/Admin.tsx"
  - "src/components/admin/**"
  - "src/components/InstallGuide.tsx"
  - "src/components/InstallPromptDialog.tsx"
  - "src/contexts/**"
  - "src/lib/doppelkonto.ts"
  - "src/lib/phone.ts"
  - "src/lib/pwaInstall.ts"
  - "supabase/functions/admin-create-employee/**"
  - "supabase/functions/admin-update-email/**"
  - "supabase/functions/send-invitation/**"
  - "supabase/functions/send-sms-hook/**"
  - "supabase/functions/_shared/sms.ts"
  - "supabase/functions/_shared/mail.ts"
---

# Anmeldung, Mitarbeiter, Rechte

## Anmeldung / Einladung
- **Nummer + Passwort** ist der Standard, SMS-Code nur Reserve (10.09.). Passwort immer „willroider“ +
  4 Ziffern (`generateSimplePassword` in `_shared/sms.ts`) — Christoph: „das passwort soll immer einfach
  irgendwas mit willroider und einer nummer hinten sein“. Die SMS enthält die Anleitung, keinen Code-Zwang.
- Einladung per SMS oder E-Mail (01.09.); die Handynummer wird immer als Anmeldenummer gesetzt.
  „Zugang senden“: Nummer eintippen, senden — ein Schritt; doppelte Nummern mit Namen.
- **Eine falsche Anmeldung legt nie ein Konto an** (SMS-OTP mit `shouldCreateUser: false`). Neu entsteht nur
  etwas über „Registrieren“ (J. Maurer, 04.09. Geisterkonten Lampersberger/Tauchhammer; 19.10. Fall Fischer).
- Doppelte Registrierung verhindern (19.10.): `registrierung_pruefen(vorname, nachname)` vor `signUp`, auch
  anonym, liefert nur „schon angelegt“ + Art (telefon/email). `lib/doppelkonto.ts` zeigt „gibt es schon als …“.
- **Zusammenführen** statt nur löschen: `doppelte_anmeldung_entfernen(id)` (nur `mitarbeiter.edit`, nur nie
  freigeschaltete Konten ohne Daten), dann E-Mail per `admin-update-email` am echten Konto eintragen.
- Personalblatt: Telefonnummer wird immer im Profil gespeichert; Häkchen „auch als Anmeldenummer/-Adresse“
  zeigen den echten Stand (RPC `anmeldedaten`) (J. Maurer, 16.09.).
- Install-Anleitung kommt nach dem ersten Anmelden von selbst, passend zum Gerät (10.09.).
- Platzhalter-Adressen `…@willroider.invalid` (Leasing, ohne Mail) — Mail-Versand überspringt sie.
- Nur 9 von 33 hatten Push, 25 nur Platzhalter-Mail (22.10.) → SMS-Ersatz, siehe `push-erinnerungen.md`.

## Freischalten / Rechte
- Neue Anmeldungen sehen, freischalten, archivieren nur mit `mitarbeiter.edit` (Maurer, Pließnig) — auch in
  der DB: Trigger `profiles_freischalten_pruefen` für `is_active`/`je_freigeschaltet` (E. Winkler, 19.10.).
- Testkonten brauchen nach dem Anlegen `je_freigeschaltet = true` **und** `is_active = true`.
- **Testzugang** (Christoph, 30.10.: „mich sollte man auch in der app nicht sehen ich will nur testen“): Konten in
  `testzugaenge` (nur per SQL, RLS ohne Policies) dürfen sich anmelden, obwohl archiviert — `hat_testzugang()` in
  `Auth.tsx` (`finalizeLogin`) und `AuthContext` → `ProtectedRoute`. Archiviert = in keiner Liste, Planung,
  Erinnerung; `has_permission` prüft `is_active` nicht, die Rechte bleiben. Eingetragen ist Christophs Konto (vom
  Büro am 21.10. archiviert; „Konto noch nicht freigeschaltet“ kommt auch bei archivierten Konten). **Nicht wieder
  aktivieren und nicht per RLS ausblenden:** Sein Konto hängt an Einteilungen/Stunden/Berichten von Mai–Oktober,
  ein unsichtbares Profil ließe dort Namen leer (Absturzgefahr bei Joins).
- Login-Prüfung mit Wegwerfkonto (30.10.): Admin-API anlegen (`pruef-<ts>@willroider.invalid`), archivieren, im
  Browser anmelden; Aufräumen = Auth-User löschen **plus** `aenderungsprotokoll`/`rollen_berechtigungen_audit`
  (die Log-Trigger schreiben beim Anlegen mit), danach alle uuid-Spalten auf Reste prüfen.
- Rechte je Person (`user_berechtigungen`, `MitarbeiterRechteDialog`) gehen der Rolle vor; Ordner-Ausnahme je
  Person gilt auch für Bauleiter (14.09.).
- **Einfache Handyansicht** (`einfacheAnsicht` in `AuthContext`): Mitarbeiter starten in Mein Tag, kurzes Menü.
  Das kurze Menü (`EINFACH` in `AppShell.tsx`) enthält auch „Pläne“ (`/plaene`), sonst fänden Mitarbeiter ihre
  offline gespeicherten Pläne nicht (18.11.).
- Mitarbeiter/Vorarbeiter sehen keine Kosten (Christoph, 05/2026: „die Menüpunkte 'Kosten' nicht sehen“).
- Kalkulator und Anleitung sind aus dem Menü genommen (Christoph, 15.09.), Routen bestehen noch.
- Schutz gegen versehentliche Stammdaten-Änderungen (18.07., Anlass Fischer-Fall).

## Leasing Personal (Kundenmail 20.10.)
- Reiter „Leasing Personal“ in Mitarbeiter & Partien; `zeiterfassung_typ = 'leasing'`, `profiles.leasing_firma`.
  Kein App-Zugang, einteilbar, Polier schreibt die Stunden. Christoph: **kein Stundenbericht**, Prüfung in der
  Stundenauswertung (Filter Eigenes/Leasing, Summe je Firma). Nicht in Zugang senden, Urlaubs-/ZA-Konten,
  Lohnzettel. `admin-create-employee` mit `leasing: true` (Platzhalter-Mail, Zufallspasswort, Rolle Mitarbeiter).
- `AuthContext` lädt Profil/Rolle/Rechte bei `TOKEN_REFRESHED` derselben Person höchstens 1×/min (18.11.2026). Grund: Bei vorgestellter Geräteuhr löste jedes Neuladen die nächste Token-Erneuerung aus (Endlosschleife, 429, danach Abfragen als `anon`). Diese Sperre nicht entfernen; Rechte-Änderungen kommen weiter über Realtime bzw. beim nächsten Neuladen.

## Start ohne Netz (18.11.2026, Plan-Viewer offline)
- Ist der Zugang abgelaufen und kein Netz da, hängt `supabase.auth.getSession()` (und jede Abfrage) in Wiederholungen →
  App blieb bei „Lädt…“. `AuthContext` startet offline nach 2,5 s mit der gespeicherten Anmeldung, lädt Profil/Rechte
  erst mit Netz (Ereignis `online`). Offline-Code nie auf `getSession()` warten lassen (`lib/plan/planSpeicher.nutzerId`).
- Offline-Pläne, wartende Kopien und offene Tabs gehören je einer Person (geteiltes Tablet).

## Eigene Rollen (03.12.2026, Rolle „Werkleiter“ – C. Pließnig)
- Neue Rollen nur als Zeile in `rollen` (legacy_enum NULL, kein neuer `app_role`-Wert); der Sync-Trigger setzt dann
  `user_roles.role = 'mitarbeiter'`. Deshalb im Frontend nie am Enum festmachen, ob jemand „Mitarbeiter“ ist:
  `AuthContext.rolleSchluessel` (aus `rollen`) nutzen – sonst bekam eine eigene Rolle das kurze Handymenü.
- Ordner-Sichtbarkeit (`app_settings.ordner_visibility`, DB `sichtbare_ordner`/`darf_ordner_sehen`) geht je
  `rollen.schluessel`; fehlt der Eintrag, sieht die Rolle nur die Mindestliste. Werkleiter startete mit den Rechten
  und Ordnern der Rolle Mitarbeiter. „Neuer Mitarbeiter“-Dialog bietet eigene Rollen an (setzt `rolle_id` nachträglich). Kopfzeile/Konto-Menü zeigen `rolleBezeichnung` aus `rollen`.
- Toasts: `TOAST_LIMIT = 1` (`use-toast.ts`) – eine Warnung mitten im Ablauf wird von der nächsten Erfolgsmeldung sofort
  verdrängt. Warnungen in die Schlussmeldung einbauen (04.12.2026: „Rolle nicht gesetzt“ im Neuer-Mitarbeiter-Dialog war nie sichtbar).
