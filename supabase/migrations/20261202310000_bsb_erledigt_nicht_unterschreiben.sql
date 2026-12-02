-- Gegenprobe 02.12.2026: „Ohne Unterschrift erledigt“ (J. Maurer) sperrte das Unterschreiben nur in der
-- Oberfläche. Jetzt lehnt auch die RPC einen erledigten Bericht ab (sonst ginge er per älterem App-Stand
-- oder direktem Aufruf doch noch ins Büro). Rest der Funktion unverändert (Stand 20261201100000).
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
  IF r.erledigt_ohne_unterschrift_am IS NOT NULL THEN
    RAISE EXCEPTION 'Dieser Bericht wurde vom Büro als erledigt markiert und muss nicht mehr unterschrieben werden';
  END IF;
  UPDATE public.stunden_berichte
    SET status = 'unterschrieben',
        unterschrift_data = p_unterschrift,
        unterschrieben_am = NOW(),
        snapshot = CASE WHEN r.zurueckgesetzt_am IS NOT NULL THEN r.snapshot
                        ELSE public.stunden_bericht_snapshot(r.mitarbeiter_id, r.von_datum, r.bis_datum) END
    WHERE id = p_id;
END $function$;
