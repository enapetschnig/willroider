-- =====================================================================
-- Wochen-Soll mit Stichtag (Wunsch J. Maurer 30.11.2026: „Bei Frau
-- Köstenberger ist ab 1.12.2026 der Tätigkeitsbericht zu ändern 20 Std pro
-- Woche Mo 5 Di 5 Mi 5 Do 5").
--
-- profile_konten_settings.soll_woche bekommt optional
--   "ab": [{"datum":"YYYY-MM-DD","woche":[Mo..So],"gerade_kw":[…]?}, …]
-- Ab `datum` gilt das dortige Muster, davor das Grundmuster `woche`.
-- Rückwärtsverträglich: `woche` bleibt, alter Code liest nur das Grundmuster.
-- Spiegel: src/lib/taetigkeitsbericht.ts → wochenSollAm/sollAusWoche.
-- =====================================================================

CREATE OR REPLACE FUNCTION public.soll_woche_am(p_ws jsonb, p_datum date)
RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT e
       FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(p_ws -> 'ab') = 'array' THEN p_ws -> 'ab' ELSE '[]'::jsonb END
            ) e
      WHERE jsonb_typeof(e -> 'woche') = 'array'
        AND (e ->> 'datum') <= to_char(p_datum, 'YYYY-MM-DD')
      ORDER BY e ->> 'datum' DESC
      LIMIT 1),
    p_ws);
$$;

CREATE OR REPLACE FUNCTION public.tages_soll(p_uid uuid, p_datum date)
RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT ROUND(
    CASE
      WHEN jsonb_typeof(s.soll_woche -> 'woche') = 'array' THEN
        COALESCE((
          (CASE
             WHEN jsonb_typeof(public.soll_woche_am(s.soll_woche, p_datum) -> 'gerade_kw') = 'array'
              AND EXTRACT(WEEK FROM p_datum)::int % 2 = 0
             THEN public.soll_woche_am(s.soll_woche, p_datum) -> 'gerade_kw'
             ELSE public.soll_woche_am(s.soll_woche, p_datum) -> 'woche'
           END) ->> (EXTRACT(ISODOW FROM p_datum)::int - 1)
        )::numeric, 0)
      ELSE
        (CASE
           WHEN s.modell = 'fix_40h' THEN
             CASE WHEN EXTRACT(ISODOW FROM p_datum) BETWEEN 1 AND 5 THEN 8.0 ELSE 0 END
           WHEN s.modell = 'individuell' THEN
             CASE WHEN EXTRACT(ISODOW FROM p_datum) BETWEEN 1 AND 5 THEN s.tagesnorm ELSE 0 END
           WHEN s.modell = 'angestellter' THEN
             CASE WHEN EXTRACT(ISODOW FROM p_datum) BETWEEN 1 AND 4 THEN 8.5
                  WHEN EXTRACT(ISODOW FROM p_datum) = 5 THEN 5.0 ELSE 0 END
           ELSE  -- zimmerei_sommer: aus Kalender, sonst Tagesnorm-Fallback
             CASE
               WHEN k.jahr IS NULL THEN
                 CASE WHEN EXTRACT(ISODOW FROM p_datum) BETWEEN 1 AND 5 THEN s.tagesnorm ELSE 0 END
               ELSE COALESCE(
                 CASE EXTRACT(ISODOW FROM p_datum)::int
                   WHEN 1 THEN k.soll_mo WHEN 2 THEN k.soll_di WHEN 3 THEN k.soll_mi
                   WHEN 4 THEN k.soll_do WHEN 5 THEN k.soll_fr WHEN 6 THEN k.soll_sa
                   WHEN 7 THEN k.soll_so END, 0)
             END
         END) * s.beschgrad
    END, 2)
  FROM (
    SELECT COALESCE(tagesnorm_stunden, 8.0) AS tagesnorm,
           COALESCE(beschaeftigungsgrad, 1.0) AS beschgrad,
           COALESCE(arbeitszeitmodell, 'zimmerei_sommer') AS modell,
           soll_woche
      FROM public.profile_konten_settings WHERE profile_id = p_uid
    UNION ALL SELECT 8.0, 1.0, 'zimmerei_sommer', NULL::jsonb
    LIMIT 1
  ) s
  LEFT JOIN public.arbeitszeitkalender k
    ON k.jahr = EXTRACT(ISOYEAR FROM p_datum)::int
   AND k.kw   = EXTRACT(WEEK FROM p_datum)::int;
$$;

COMMENT ON COLUMN public.profile_konten_settings.soll_woche IS
  'Eigenes Wochen-Soll: {"woche":[Mo..So], "gerade_kw":[Mo..So]?, "ab":[{"datum":"YYYY-MM-DD","woche":[…],"gerade_kw":[…]?}]?} — geht dem Arbeitszeitmodell vor (absolut, ohne Beschäftigungsgrad); ab Stichtag gilt das jeweilige ab-Muster.';

-- Birgit Köstenberger: bis 30.11.2026 Mo–Mi 2, Do 1,5 (7,5 h);
-- ab 01.12.2026 Mo–Do je 5 h = 20 h/Woche. (Sicherung des alten Werts:
-- ~/roboter/sicherungen/willroider-2026-11-30-soll_woche-koestenberger.json)
UPDATE public.profile_konten_settings
   SET soll_woche = '{"woche":[2,2,2,1.5,0,0,0],"ab":[{"datum":"2026-12-01","woche":[5,5,5,5,0,0,0]}]}'::jsonb
 WHERE profile_id = 'd8c04eee-5211-4e36-8e08-0fd188b08ee0';

NOTIFY pgrst, 'reload schema';
