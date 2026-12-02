-- Bundesheer als eigene Abwesenheit (Wunsch C. Pließnig 02.12.2026).
-- Eigene Datei: ALTER TYPE … ADD VALUE muss committed sein, bevor die
-- Funktionen in 20261202100100_bundesheer.sql den Wert verwenden.
ALTER TYPE public.tag_status ADD VALUE IF NOT EXISTS 'bundesheer' AFTER 'polierschule';
