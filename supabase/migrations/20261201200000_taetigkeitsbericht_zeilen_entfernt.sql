-- Tätigkeitsbericht: mit dem Mistkübel entfernte (leere) Kostenstellen-Zeilen merken,
-- je Person und Periode. Vorher lebte das Entfernen nur im Browser — nach Neuladen
-- oder Periodenwechsel kamen die aus der Vorperiode übernommenen Zeilen wieder
-- (J. Mainhard, 01.12.2026: „gehen nicht zu löschen“).
create table if not exists public.taetigkeitsbericht_zeilen_entfernt (
  mitarbeiter_id uuid not null references auth.users(id) on delete cascade,
  jahr int not null,
  monat int not null,
  zeile_key text not null,
  created_at timestamptz not null default now(),
  primary key (mitarbeiter_id, jahr, monat, zeile_key)
);

alter table public.taetigkeitsbericht_zeilen_entfernt enable row level security;

drop policy if exists tb_zeilen_entfernt_select on public.taetigkeitsbericht_zeilen_entfernt;
create policy tb_zeilen_entfernt_select on public.taetigkeitsbericht_zeilen_entfernt
  for select to authenticated using (
    mitarbeiter_id = auth.uid()
    or public.is_admin_role(auth.uid())
    or public.has_permission(auth.uid(), 'stunden.taetigkeitsbericht')
  );

drop policy if exists tb_zeilen_entfernt_modify on public.taetigkeitsbericht_zeilen_entfernt;
create policy tb_zeilen_entfernt_modify on public.taetigkeitsbericht_zeilen_entfernt
  for all to authenticated
  using (mitarbeiter_id = auth.uid() or public.is_admin_role(auth.uid()))
  with check (mitarbeiter_id = auth.uid() or public.is_admin_role(auth.uid()));

grant select, insert, update, delete on public.taetigkeitsbericht_zeilen_entfernt to authenticated;
