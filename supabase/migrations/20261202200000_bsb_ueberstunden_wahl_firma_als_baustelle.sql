-- J. Maurer, 02.12.2026 (Wunsch auf /stundenbericht):
-- 1) „Bei Krainer Oberrauner und Nicolitsch ist immer Baustelle auf dem Bericht einzutragen Ausnahmeregelung“
--    → Schalter je Person: Firma-Stunden auf einer Baustellen-Kostenstelle stehen am
--      Baustellenstundenbericht als Baustelle (ohne „(in der Firma)“). Nur Anzeige/PDF,
--      gespeicherte Stunden und Taggeld bleiben unverändert.
-- 2) „… am ende des Monats die möglichkeit haben ob sie überstunden ansparen wollen oder
--    ausbezahlt und wieviel Stunden wenn nichts ausgefüllt wird gilt die hausregel
--    ansparren bis 100Std der rest wird ausbezahlt“
--    → Wahl am Stundenbericht Teil II; beim Bestätigen bucht die App die Auszahlung
--      vom ZA-Konto (za_buchungen art 'auszahlung', negativ).

-- ── 1) Firma als Baustelle am Bericht ──────────────────────────────────────
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS bsb_firma_als_baustelle boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.profiles.bsb_firma_als_baustelle IS
  'Ausnahmeregelung (J. Maurer 02.12.2026): Firma-Stunden auf Baustellen-KST stehen am BSB als Baustelle.';

UPDATE public.profiles SET bsb_firma_als_baustelle = true
 WHERE id IN ('0c9ca319-af51-4a9e-b639-2c68457f95b9',  -- Wolfgang Krainer
              '718cca45-e087-4c3a-8c85-f58b6381f1b8',  -- Bernhard Oberrauner
              '7d051cba-f373-4259-8cd3-5cf172c11be0'); -- Josef Nikolic („Nicolitsch“)

-- ── 2) Überstunden-Wahl am Monatsende ──────────────────────────────────────
ALTER TABLE public.stunden_berichte
  ADD COLUMN IF NOT EXISTS ueberstunden_wahl text
    CHECK (ueberstunden_wahl IN ('ansparen', 'auszahlen')),
  ADD COLUMN IF NOT EXISTS ueberstunden_auszahlen numeric(7,2)
    CHECK (ueberstunden_auszahlen IS NULL OR ueberstunden_auszahlen >= 0),
  ADD COLUMN IF NOT EXISTS ueberstunden_ausbezahlt numeric(7,2),
  ADD COLUMN IF NOT EXISTS ueberstunden_buchung_id uuid
    REFERENCES public.za_buchungen(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.stunden_berichte.ueberstunden_wahl IS
  'NULL = Hausregel (ZA bis 100 h ansparen, Rest auszahlen); ansparen; auszahlen (Stunden in ueberstunden_auszahlen). Nur Teil II.';
COMMENT ON COLUMN public.stunden_berichte.ueberstunden_ausbezahlt IS
  'Beim Bestätigen tatsächlich vom ZA-Konto ausbezahlte Stunden (0 = nichts). NULL = noch nicht gebucht.';

-- Hausregel-Grenze an einer Stelle
CREATE OR REPLACE FUNCTION public.za_hausregel_grenze()
RETURNS numeric LANGUAGE sql IMMUTABLE AS $$ SELECT 100::numeric $$;

-- Wahl speichern: Mitarbeiter selbst, solange der Bericht offen ist;
-- Verwaltung bis zur Bestätigung.
CREATE OR REPLACE FUNCTION public.stunden_bericht_ueberstunden_wahl(
  p_id uuid, p_wahl text, p_stunden numeric)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  r public.stunden_berichte;
  v_admin boolean := public.is_admin_role(auth.uid());
  v_text text;
BEGIN
  SELECT * INTO r FROM public.stunden_berichte WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bericht nicht gefunden';
  END IF;
  IF r.teil <> 2 THEN
    RAISE EXCEPTION 'Die Überstunden-Wahl gibt es nur am Monatsende (Teil II)';
  END IF;
  IF v_admin THEN
    IF r.status NOT IN ('offen', 'unterschrieben') THEN
      RAISE EXCEPTION 'Bericht ist schon bestätigt – zuerst zurücksetzen';
    END IF;
  ELSIF r.mitarbeiter_id = auth.uid() THEN
    IF r.status <> 'offen' THEN
      RAISE EXCEPTION 'Bericht ist schon unterschrieben';
    END IF;
  ELSE
    RAISE EXCEPTION 'nicht berechtigt';
  END IF;

  IF p_wahl IS NOT NULL AND p_wahl NOT IN ('ansparen', 'auszahlen') THEN
    RAISE EXCEPTION 'Ungültige Wahl';
  END IF;
  IF p_wahl = 'auszahlen' AND (p_stunden IS NULL OR p_stunden <= 0) THEN
    RAISE EXCEPTION 'Bitte die Stunden zum Auszahlen angeben';
  END IF;

  UPDATE public.stunden_berichte
     SET ueberstunden_wahl = p_wahl,
         ueberstunden_auszahlen = CASE WHEN p_wahl = 'auszahlen' THEN ROUND(p_stunden, 2) END
   WHERE id = p_id;

  IF r.ueberstunden_wahl IS DISTINCT FROM p_wahl
     OR r.ueberstunden_auszahlen IS DISTINCT FROM (CASE WHEN p_wahl = 'auszahlen' THEN ROUND(p_stunden, 2) END) THEN
    v_text := CASE p_wahl
      WHEN 'ansparen' THEN 'Überstunden: alle ansparen'
      WHEN 'auszahlen' THEN 'Überstunden: ' || ROUND(p_stunden, 2) || ' h auszahlen'
      ELSE 'Überstunden: Hausregel (bis 100 h ansparen, Rest auszahlen)' END;
    INSERT INTO public.stunden_bericht_aenderungen (stunden_bericht_id, autor_id, art, details)
    VALUES (p_id, auth.uid(), 'ueberstunden_wahl', v_text);
  END IF;
END $function$;

REVOKE ALL ON FUNCTION public.stunden_bericht_ueberstunden_wahl(uuid, text, numeric) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.stunden_bericht_ueberstunden_wahl(uuid, text, numeric) TO authenticated;

-- Auszahlung buchen (nach dem Monatsabschluss, beim Bestätigen von Teil II).
CREATE OR REPLACE FUNCTION public.stunden_bericht_ueberstunden_buchen(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  r public.stunden_berichte;
  v_saldo numeric;
  v_aus numeric;
  v_za_id uuid;
  v_notiz text;
BEGIN
  IF NOT public.is_admin_role(auth.uid()) THEN
    RAISE EXCEPTION 'nicht berechtigt';
  END IF;
  SELECT * INTO r FROM public.stunden_berichte WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR r.teil <> 2 THEN
    RETURN;
  END IF;
  -- schon gebucht → nie doppelt
  IF r.ueberstunden_ausbezahlt IS NOT NULL OR r.ueberstunden_buchung_id IS NOT NULL THEN
    RETURN;
  END IF;

  SELECT COALESCE(SUM(stunden), 0) INTO v_saldo
    FROM public.za_buchungen WHERE mitarbeiter_id = r.mitarbeiter_id;

  IF r.ueberstunden_wahl = 'ansparen' THEN
    v_aus := 0;
    v_notiz := 'alle ansparen (Wahl Mitarbeiter)';
  ELSIF r.ueberstunden_wahl = 'auszahlen' THEN
    v_aus := LEAST(COALESCE(r.ueberstunden_auszahlen, 0), GREATEST(v_saldo, 0));
    v_notiz := CONCAT('Wahl Mitarbeiter: ', r.ueberstunden_auszahlen, ' h auszahlen');
  ELSE
    v_aus := GREATEST(v_saldo - public.za_hausregel_grenze(), 0);
    v_notiz := 'Hausregel: bis 100 h ansparen, Rest auszahlen';
  END IF;
  v_aus := ROUND(v_aus, 2);

  IF v_aus > 0 THEN
    INSERT INTO public.za_buchungen
      (mitarbeiter_id, art, stunden, wirksam_am, monat, notiz, erstellt_von)
    VALUES
      (r.mitarbeiter_id, 'auszahlung', -v_aus, r.bis_datum, TO_CHAR(r.von_datum, 'YYYY-MM'),
       CONCAT('Stundenbericht ', TO_CHAR(r.von_datum, 'MM/YYYY'), ' Teil II – ', v_notiz,
              ' (ZA vorher ', ROUND(v_saldo, 2), ' h)'),
       auth.uid())
    RETURNING id INTO v_za_id;
  END IF;

  UPDATE public.stunden_berichte
     SET ueberstunden_ausbezahlt = v_aus,
         ueberstunden_buchung_id = v_za_id
   WHERE id = p_id;
END $function$;

REVOKE ALL ON FUNCTION public.stunden_bericht_ueberstunden_buchen(uuid) FROM public, anon, authenticated;

-- Rücknahme (beim Wieder-Öffnen/Zurücksetzen über monatsabschluss_oeffnen, beim Löschen per Trigger)
CREATE OR REPLACE FUNCTION public.stunden_bericht_ueberstunden_storno(
  p_von_datum date, p_bis_datum date, p_mitarbeiter_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_ids uuid[];
BEGIN
  SELECT array_agg(ueberstunden_buchung_id) FILTER (WHERE ueberstunden_buchung_id IS NOT NULL)
    INTO v_ids
    FROM public.stunden_berichte
   WHERE mitarbeiter_id = p_mitarbeiter_id
     AND von_datum = p_von_datum AND bis_datum = p_bis_datum;

  UPDATE public.stunden_berichte
     SET ueberstunden_ausbezahlt = NULL,
         ueberstunden_buchung_id = NULL
   WHERE mitarbeiter_id = p_mitarbeiter_id
     AND von_datum = p_von_datum AND bis_datum = p_bis_datum
     AND (ueberstunden_ausbezahlt IS NOT NULL OR ueberstunden_buchung_id IS NOT NULL);

  IF v_ids IS NOT NULL THEN
    DELETE FROM public.za_buchungen WHERE id = ANY (v_ids);
  END IF;
END $function$;

REVOKE ALL ON FUNCTION public.stunden_bericht_ueberstunden_storno(date, date, uuid) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.monatsabschluss_oeffnen(p_von_datum date, p_bis_datum date, p_mitarbeiter_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_za_id UUID;
BEGIN
  IF NOT public.is_admin_role(auth.uid()) THEN
    RAISE EXCEPTION 'nicht berechtigt';
  END IF;

  SELECT za_buchung_id INTO v_za_id
    FROM public.monatsabschluss
    WHERE mitarbeiter_id = p_mitarbeiter_id
      AND von_datum = p_von_datum
      AND bis_datum = p_bis_datum;

  DELETE FROM public.monatsabschluss
    WHERE mitarbeiter_id = p_mitarbeiter_id
      AND von_datum = p_von_datum
      AND bis_datum = p_bis_datum;

  IF v_za_id IS NOT NULL THEN
    DELETE FROM public.za_buchungen WHERE id = v_za_id;
  END IF;

  -- Überstunden-Auszahlung dieses Berichts ebenfalls zurücknehmen (02.12.2026)
  PERFORM public.stunden_bericht_ueberstunden_storno(p_von_datum, p_bis_datum, p_mitarbeiter_id);
END $function$;

CREATE OR REPLACE FUNCTION public.stunden_bericht_bestaetigen(p_id uuid, p_unterschrift text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  IF r.status <> 'unterschrieben' THEN
    RAISE EXCEPTION 'Bericht ist nicht im Status unterschrieben';
  END IF;

  UPDATE public.stunden_berichte
    SET status = 'bestaetigt',
        bestaetigt_von = auth.uid(),
        bestaetigt_am = NOW(),
        bestaetigt_unterschrift_data = COALESCE(p_unterschrift, bestaetigt_unterschrift_data)
    WHERE id = p_id;

  PERFORM public.monatsabschluss_durchfuehren(r.von_datum, r.bis_datum, r.mitarbeiter_id);
  PERFORM public.stunden_bericht_ueberstunden_buchen(p_id);
END $function$;

CREATE OR REPLACE FUNCTION public.stunden_bericht_versenden(p_id uuid, p_mail text, p_unterschrift text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r public.stunden_berichte;
  ist_neue_bestaetigung BOOLEAN := FALSE;
BEGIN
  IF NOT public.is_admin_role(auth.uid()) THEN
    RAISE EXCEPTION 'nicht berechtigt';
  END IF;
  IF p_mail IS NULL OR LENGTH(TRIM(p_mail)) = 0 THEN
    RAISE EXCEPTION 'Empfänger-Mail fehlt';
  END IF;

  SELECT * INTO r FROM public.stunden_berichte WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bericht nicht gefunden';
  END IF;
  IF r.status = 'offen' THEN
    RAISE EXCEPTION 'Bericht ist noch offen — der MA muss zuerst unterschreiben';
  END IF;

  IF r.status = 'unterschrieben' THEN
    ist_neue_bestaetigung := TRUE;
    UPDATE public.stunden_berichte
      SET status                       = 'versendet',
          bestaetigt_von               = auth.uid(),
          bestaetigt_am                = NOW(),
          bestaetigt_unterschrift_data = COALESCE(p_unterschrift, bestaetigt_unterschrift_data),
          versendet_am                 = NOW(),
          versendet_an_mail            = p_mail
      WHERE id = p_id;
  ELSE
    UPDATE public.stunden_berichte
      SET status                       = 'versendet',
          versendet_am                 = NOW(),
          versendet_an_mail            = p_mail,
          bestaetigt_unterschrift_data = COALESCE(p_unterschrift, bestaetigt_unterschrift_data)
      WHERE id = p_id;
  END IF;

  IF ist_neue_bestaetigung THEN
    PERFORM public.monatsabschluss_durchfuehren(r.von_datum, r.bis_datum, r.mitarbeiter_id);
    PERFORM public.stunden_bericht_ueberstunden_buchen(p_id);
  END IF;
END $function$;

-- Bericht gelöscht → seine Auszahlung auch (sonst würde ein neu erzeugter Bericht doppelt auszahlen)
CREATE OR REPLACE FUNCTION public.trg_stunden_bericht_ueberstunden_loeschen()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF OLD.ueberstunden_buchung_id IS NOT NULL THEN
    DELETE FROM public.za_buchungen WHERE id = OLD.ueberstunden_buchung_id;
  END IF;
  RETURN NULL;
END $function$;

DROP TRIGGER IF EXISTS trg_stunden_bericht_ueberstunden_loeschen ON public.stunden_berichte;
CREATE TRIGGER trg_stunden_bericht_ueberstunden_loeschen
  AFTER DELETE ON public.stunden_berichte
  FOR EACH ROW EXECUTE FUNCTION public.trg_stunden_bericht_ueberstunden_loeschen();
