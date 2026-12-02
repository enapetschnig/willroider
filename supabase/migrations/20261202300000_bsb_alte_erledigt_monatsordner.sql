-- J. Maurer, 02.12.2026 (/stundenberichte):
--  1) „Hier alle alten auf erfüllt setzen ab 1.12 für alle scharf schalten …“
--     → Alte Stundenberichte, die noch auf die Mitarbeiter-Unterschrift warten, werden als
--       „erledigt (ohne Unterschrift)“ markiert. Der Status bleibt 'offen' (kein neuer Enum-Wert —
--       ältere App-Stände zeigen sonst einen unbekannten Status), es gibt KEINE Bestätigung,
--       KEINE ZA-Buchung, KEINEN Versand und KEIN Archiv. Sie verschwinden nur aus der
--       Warteliste, aus den Hinweisen und den Erinnerungen. Die Verwaltung kann das im
--       Stundenbericht wieder aufheben.
--  2) „… direkt im Ordner speichern für nächstes Jahr … Stundenlisten 2027 darunter Monatlich
--     einen Ordner anlegen“
--     → app_settings.bericht_ablage.stundenbericht.monatsordner_ab = 2027: ab 2027 legt
--       bericht-ablegen unter „Stundenlisten <Jahr>“ je Monat einen Ordner „01 Jänner“ … an.

ALTER TABLE public.stunden_berichte
  ADD COLUMN IF NOT EXISTS erledigt_ohne_unterschrift_am TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS erledigt_ohne_unterschrift_von UUID REFERENCES auth.users(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.stunden_berichte.erledigt_ohne_unterschrift_am IS
  'Von der Verwaltung als erledigt markiert, ohne Mitarbeiter-Unterschrift (J. Maurer 02.12.2026). Status bleibt offen.';

CREATE OR REPLACE FUNCTION public.stunden_bericht_erledigt_setzen(p_id uuid, p_erledigt boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  r public.stunden_berichte;
BEGIN
  IF NOT public.is_admin_role(auth.uid()) THEN
    RAISE EXCEPTION 'nicht berechtigt';
  END IF;
  SELECT * INTO r FROM public.stunden_berichte WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bericht nicht gefunden';
  END IF;
  IF p_erledigt AND r.status <> 'offen' THEN
    RAISE EXCEPTION 'Nur Berichte, die noch auf die Unterschrift warten, lassen sich so erledigen';
  END IF;

  UPDATE public.stunden_berichte
    SET erledigt_ohne_unterschrift_am = CASE WHEN p_erledigt THEN NOW() ELSE NULL END,
        erledigt_ohne_unterschrift_von = CASE WHEN p_erledigt THEN auth.uid() ELSE NULL END
    WHERE id = p_id;

  INSERT INTO public.stunden_bericht_aenderungen (stunden_bericht_id, autor_id, art, details)
  VALUES (p_id, auth.uid(), CASE WHEN p_erledigt THEN 'erledigt' ELSE 'wieder_offen' END,
          CASE WHEN p_erledigt THEN 'Ohne Unterschrift als erledigt markiert'
               ELSE 'Erledigt-Markierung aufgehoben – wartet wieder auf Unterschrift' END);
END $$;

REVOKE ALL ON FUNCTION public.stunden_bericht_erledigt_setzen(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stunden_bericht_erledigt_setzen(uuid, boolean) TO authenticated;

-- Bestand: alle alten (Periode bis 30.11.2026), die noch auf die Unterschrift warten.
-- Sicherung der betroffenen Zeilen vorher (zusätzlich JSON unter ~/roboter/sicherungen/).
CREATE TABLE IF NOT EXISTS public.sicherung_20261202_bsb_alt_erledigt AS
  SELECT * FROM public.stunden_berichte WHERE false;
ALTER TABLE public.sicherung_20261202_bsb_alt_erledigt ENABLE ROW LEVEL SECURITY;
INSERT INTO public.sicherung_20261202_bsb_alt_erledigt
  SELECT * FROM public.stunden_berichte s
  WHERE s.status = 'offen' AND s.bis_datum < DATE '2026-12-01'
    AND s.erledigt_ohne_unterschrift_am IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.sicherung_20261202_bsb_alt_erledigt x WHERE x.id = s.id);

UPDATE public.stunden_berichte
  SET erledigt_ohne_unterschrift_am = NOW()
  WHERE status = 'offen' AND bis_datum < DATE '2026-12-01'
    AND erledigt_ohne_unterschrift_am IS NULL;

-- Monatsordner in SharePoint ab 2027 (Tätigkeitsberichte unverändert).
UPDATE public.app_settings
  SET value = jsonb_set(value, '{stundenbericht,monatsordner_ab}', '2027'::jsonb, true)
  WHERE key = 'bericht_ablage' AND value ? 'stundenbericht';
