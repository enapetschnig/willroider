-- J. Maurer, 01.12.2026 (Stundenbericht Granitzer Nov. II):
-- „ich muss die möglichkeit haben ihn den Bericht zur nochmaligen unterschrift zurück zu setzen
--  damit er falsche stunden selber ändern kann“
--
-- Neue RPC stunden_bericht_zur_unterschrift(p_id): Verwaltung setzt einen unterschriebenen,
-- bestätigten oder versendeten Bericht zurück auf 'offen'. Unterschrift, Bestätigung und Versand
-- werden geleert, ein Perioden-Abschluss (ZA-Buchung) wird zurückgenommen (entsteht beim nächsten
-- Bestätigen neu). Archiv-PDFs markiert der bestehende Trigger archiv_ueberholt_bsb als überholt.
-- Der Vergleichsstand (snapshot) bleibt der zuerst unterschriebene → was der Mitarbeiter danach
-- ändert, ist beim nochmaligen Prüfen gelb markiert (zurueckgesetzt_am merkt sich das).

ALTER TABLE public.stunden_berichte
  ADD COLUMN IF NOT EXISTS zurueckgesetzt_am TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.stunden_bericht_zur_unterschrift(p_id uuid)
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
  IF r.status = 'offen' THEN
    RAISE EXCEPTION 'Bericht ist noch nicht unterschrieben';
  END IF;

  IF r.status IN ('bestaetigt', 'versendet') THEN
    PERFORM public.monatsabschluss_oeffnen(r.von_datum, r.bis_datum, r.mitarbeiter_id);
  END IF;

  UPDATE public.stunden_berichte
    SET status = 'offen',
        unterschrift_data = NULL,
        unterschrieben_am = NULL,
        bestaetigt_von = NULL,
        bestaetigt_am = NULL,
        bestaetigt_unterschrift_data = NULL,
        versendet_am = NULL,
        versendet_an_mail = NULL,
        zurueckgesetzt_am = NOW()
    WHERE id = p_id;

  INSERT INTO public.stunden_bericht_aenderungen (stunden_bericht_id, autor_id, art, details)
  VALUES (p_id, auth.uid(), 'zurueckgesetzt', 'Zur nochmaligen Unterschrift zurückgesetzt');
END $$;

REVOKE ALL ON FUNCTION public.stunden_bericht_zur_unterschrift(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stunden_bericht_zur_unterschrift(uuid) TO authenticated;

-- Nochmalige Unterschrift: Vergleichsstand bleibt der zuerst unterschriebene.
CREATE OR REPLACE FUNCTION public.stunden_bericht_unterschreiben(p_id uuid, p_unterschrift text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r public.stunden_berichte;
BEGIN
  SELECT * INTO r FROM public.stunden_berichte WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bericht nicht gefunden';
  END IF;
  IF r.mitarbeiter_id <> auth.uid() AND NOT public.is_admin_role(auth.uid()) THEN
    RAISE EXCEPTION 'nicht berechtigt';
  END IF;
  IF r.status <> 'offen' THEN
    RAISE EXCEPTION 'Bericht ist nicht im Status offen';
  END IF;
  UPDATE public.stunden_berichte
    SET status = 'unterschrieben',
        unterschrift_data = p_unterschrift,
        unterschrieben_am = NOW(),
        -- Vergleichsstand = was der Mitarbeiter (zuerst) unterschrieben hat (J. Maurer, 20.11./01.12.2026)
        snapshot = CASE WHEN r.zurueckgesetzt_am IS NOT NULL THEN r.snapshot
                        ELSE public.stunden_bericht_snapshot(r.mitarbeiter_id, r.von_datum, r.bis_datum) END
    WHERE id = p_id;
END $function$;

NOTIFY pgrst, 'reload schema';
