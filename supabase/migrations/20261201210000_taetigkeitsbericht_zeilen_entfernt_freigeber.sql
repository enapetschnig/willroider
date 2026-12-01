-- Entfernte TB-Zeilen: Lesen wie bei taetigkeitsbericht_unterschriften/stunden_tage/fahrtenbuch
-- auch für Freigeber (darf_tb_freigeben) — sonst sieht der Freigeber die vom Angestellten
-- entfernten Vormonats-Zeilen wieder.
drop policy if exists tb_zeilen_entfernt_select on public.taetigkeitsbericht_zeilen_entfernt;
create policy tb_zeilen_entfernt_select on public.taetigkeitsbericht_zeilen_entfernt
  for select to authenticated using (
    mitarbeiter_id = (select auth.uid())
    or (select public.is_admin_role((select auth.uid())))
    or (select public.has_permission((select auth.uid()), 'stunden.taetigkeitsbericht'))
    or (select public.darf_tb_freigeben((select auth.uid())))
  );
