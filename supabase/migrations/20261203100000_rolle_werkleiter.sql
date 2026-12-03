-- =====================================================================
-- Neue Rolle „Werkleiter“ (Wunsch C. Pließnig, 03.12.2026: „Bitte noch eine
-- Rolle bei den Berechtigungen hinzufügen mit dem Namen Werkleiter“).
--
-- • Eigene Zeile in `rollen` (kein neuer app_role-Enum-Wert: die DB prüft
--   Rechte nur über rollen/has_permission). legacy_enum bleibt NULL → der
--   Sync-Trigger setzt user_roles.role = 'mitarbeiter' als Basis.
-- • Startet mit den Rechten der Rolle „Mitarbeiter“ (nichts Ungefragtes
--   freigeben); die Verwaltung setzt die Häkchen unter Berechtigungen.
-- • Ordner-Sichtbarkeit: darf_ordner_sehen/sichtbare_ordner lesen
--   app_settings.ordner_visibility je rollen.schluessel → Eintrag
--   'werkleiter' = Liste der Mitarbeiter (falls noch keiner da).
--   Sicherung der Zeile: ~/roboter/sicherungen/willroider-2026-12-03-app_settings-ordner_visibility.json
-- =====================================================================

INSERT INTO public.rollen (schluessel, bezeichnung, beschreibung, is_system, legacy_enum, sort_order)
VALUES ('werkleiter', 'Werkleiter', 'Werkleitung – Rechte unter Bearbeiten festlegen.', FALSE, NULL, 40)
ON CONFLICT (schluessel) DO NOTHING;

INSERT INTO public.rollen_berechtigungen (rolle_id, berechtigung_id)
SELECT w.id, rb.berechtigung_id
  FROM public.rollen w
  JOIN public.rollen m ON m.schluessel = 'mitarbeiter'
  JOIN public.rollen_berechtigungen rb ON rb.rolle_id = m.id
 WHERE w.schluessel = 'werkleiter'
   AND NOT EXISTS (SELECT 1 FROM public.rollen_berechtigungen x WHERE x.rolle_id = w.id)
ON CONFLICT DO NOTHING;

UPDATE public.app_settings
   SET value = value::jsonb || jsonb_build_object('werkleiter', COALESCE(value::jsonb -> 'mitarbeiter', '[]'::jsonb))
 WHERE key = 'ordner_visibility'
   AND NOT (value::jsonb ? 'werkleiter');

NOTIFY pgrst, 'reload schema';
