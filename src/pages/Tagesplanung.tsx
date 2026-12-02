/**
 * Tagesplanung im klassischen Word-Layout der bestehenden Excel-/Word-Vorlage.
 * Serif-Font, schwarze 1px-Borders, fett-kursive Header.
 *
 * Page-Aufbau:
 *   - Titel-Box "Arbeitseinteilung Zimmerei"
 *   - Datum mittig (Wochentag DD.MM.YYYY)
 *   - Tabelle: BVH | Fahrz. | Tätigkeit | Mitarbeiter
 *   - Sonderfälle-Sektion (Urlaub, Krank, Schlechtwetter, Sonstige Hinweise)
 *
 * UI-Chrome (Datum-Switcher, Druck-/Freigabe-Buttons) ist via print:hidden
 * beim Drucken weg → das gedruckte Blatt sieht 1:1 wie das Original aus.
 */

import { setzePflichtUnterweisung } from "@/lib/pflichtUnterweisung";
import { STANDARD_UNTERWEISUNG_TYP } from "@/lib/unterweisungen";
import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  ChevronLeft,
  ChevronRight,
  Printer,
  Send,
  Undo2,
  Lock,
  Plus,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  X,
  Copy,
  Eye,
  ClipboardList,
  Users,
  HeartPulse,
  Sun,
  CloudRain,
  ArrowRight,
  Building2,
  Download,
  Share2,
  CalendarRange,
  GraduationCap,
  BookOpen,
  Shield,
} from "lucide-react";
import { makeTagesplanungPdf } from "@/lib/tagesplanungPdf";
import { getPoliereinsatzPaareFuerTag, vergleichePartien } from "@/lib/tagesplanung";
import { makeTagesplanungBild } from "@/lib/tagesplanungBild";
import {
  teilePdfDirektDownload,
  teilePdfViaLink,
  downloadDatei,
  type TeilenInput,
} from "@/lib/teilen";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { localIso } from "@/lib/dateFmt";
import { isWerktag, feiertagAt } from "@/lib/feiertage";
import { BaustelleCombobox } from "@/components/stunden/BaustelleCombobox";
import { useTagesplanung, type EinteilungMitDetails } from "@/hooks/useTagesplanung";
import { useTaetigkeitenStamm } from "@/hooks/useStammdatenStunden";
import type { Database } from "@/integrations/supabase/types";

type Profile = Database["public"]["Tables"]["profiles"]["Row"];
type Baustelle = Database["public"]["Tables"]["baustellen"]["Row"];
type Fahrzeug = Database["public"]["Tables"]["fahrzeuge"]["Row"];
type PartieRow = Database["public"]["Tables"]["partien"]["Row"];

const todayIso = () => localIso();

const WOCHENTAG = [
  "Sonntag",
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
];

function fmtHeaderDatum(iso: string): string {
  const d = new Date(iso + "T00:00:00");
  return `${WOCHENTAG[d.getDay()]} ${String(d.getDate()).padStart(2, "0")}.${String(
    d.getMonth() + 1,
  ).padStart(2, "0")}.${d.getFullYear()}`;
}

function moveDate(iso: string, days: number): string {
  const d = new Date(iso + "T00:00:00");
  d.setDate(d.getDate() + days);
  return localIso(d);
}

/** Erkennt PostgREST-Schema-Cache-Fehler ("Could not find the table …"),
 *  d.h. die Migration ist noch nicht auf der Cloud-DB gelaufen. */
function isSetupFehler(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  if (error.code === "PGRST205" || error.code === "42P01") return true;
  const msg = (error.message ?? "").toLowerCase();
  return (
    msg.includes("tagesplanung_freigaben") ||
    (msg.includes("could not find") && msg.includes("table"))
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────

export default function Tagesplanung() {
  const { user, hasPermission } = useAuth();
  /** Permission-gesteuert — Custom-Rollen wirken auch. */
  const darfFreigeben = hasPermission("tagesplanung.freigeben");
  const { toast } = useToast();
  const qc = useQueryClient();
  const [datum, setDatum] = useState<string>(todayIso());
  const [view, setView] = useState<"baustellen" | "mitarbeiter">("baustellen");
  const { data: plan, isLoading } = useTagesplanung(datum);
  const { data: taetigkeitenStammRoh = [] } = useTaetigkeitenStamm();
  /** Auswahlliste der Tätigkeits-Spalte: alphabetisch (statt nach der
   *  gepflegten Reihenfolge — in einer langen Liste sucht man nach dem
   *  Namen) und ohne die Büro-Kostenstellen aus dem Tätigkeitsbericht
   *  („Kalkulation", „Egger", „Pließnig" …), die hier nichts zu suchen
   *  haben. Pflegen lässt sich die Liste in der Verwaltung unter
   *  Arbeitszeit → Tätigkeiten. */
  const taetigkeitenStamm = useMemo(
    () =>
      taetigkeitenStammRoh
        .filter((t) => t.bereich !== "buero")
        .slice()
        .sort((a, b) => a.bezeichnung.localeCompare(b.bezeichnung, "de")),
    [taetigkeitenStammRoh],
  );

  /** Probe-Query bei Mount: prüft ob `tagesplanung_freigaben` in der Cloud-DB
   *  existiert. Wenn nicht, wird oben ein Banner + Setup-Dialog angeboten. */
  const [setupFehler, setSetupFehler] = useState(false);
  const [setupDialogOpen, setSetupDialogOpen] = useState(false);

  /** WhatsApp-Share-Auswahl-Dialog: wenn nicht-null, ist Dialog offen und
   *  enthält die PDF-Daten (blob/filename/text) zum Teilen. */
  const [sharePayload, setSharePayload] = useState<TeilenInput | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { error } = await supabase
        .from("tagesplanung_freigaben")
        .select("datum")
        .limit(1);
      if (!cancelled && error && isSetupFehler(error)) {
        setSetupFehler(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /** Direkt nach jeder Mutation aufrufen — invalidiert den useTagesplanung-Cache
   *  damit das UI sofort die neuen Daten zeigt (ohne auf Realtime zu warten). */
  const refresh = () => qc.invalidateQueries({ queryKey: ["tagesplan", datum] });

  /** Setzt manuell_geaendert=true mit silent-Fail. Wenn die Spalte (noch) nicht
   *  existiert (Schema-Cache veraltet oder Migration nicht durchgelaufen), wird
   *  der Fehler stillschweigend ignoriert — die App funktioniert trotzdem. */
  async function markManuell(
    table: "einteilungen" | "einteilung_mitarbeiter",
    id: string,
  ) {
    try {
      await supabase
        .from(table)
        .update({ manuell_geaendert: true } as any)
        .eq("id", id);
    } catch {
      /* ignore — Spalte fehlt oder Schema-Cache veraltet */
    }
  }

  const baustellen = useMemo(() => {
    // alle aktiven/geplanten Baustellen für „Einteilung hinzufügen"-Dialog
    return plan?.einteilungen.map((e) => e.baustelle).filter(Boolean) ?? [];
  }, [plan]);
  const [allBaustellen, setAllBaustellen] = useState<Baustelle[]>([]);
  const [allFahrzeuge, setAllFahrzeuge] = useState<Fahrzeug[]>([]);

  useEffect(() => {
    (async () => {
      const [{ data: bs }, { data: fz }] = await Promise.all([
        supabase
          .from("baustellen")
          .select("*")
          .in("status", ["aktiv", "geplant"])
          .order("bvh_name"),
        supabase.from("fahrzeuge").select("*").order("kennzeichen"),
      ]);
      // Planungen (Kostenstelle 1404895) werden nicht eingeteilt.
      setAllBaustellen(((bs as Baustelle[]) ?? []).filter((b) => (b as any).art !== "planung"));
      setAllFahrzeuge((fz as Fahrzeug[]) ?? []);
    })();
  }, []);

  // Abwesende-IDs für den MA-Picker filtern
  const abwesendIds = useMemo(
    () => new Set((plan?.abwesende ?? []).map((a) => a.ma.id)),
    [plan?.abwesende],
  );
  /** Abwesenheits-Grund im Klartext — der Picker zeigt ihn am Namen an. */
  const abwesendGrund = useMemo(() => {
    const L: Record<string, string> = {
      urlaub: "Urlaub",
      krank: "Krank",
      schlechtwetter: "Schlechtwetter",
      feiertag: "Feiertag",
      berufsschule: "Berufsschule",
      polierschule: "Polierschule",
      bundesheer: "Bundesheer",
    };
    return new Map(
      (plan?.abwesende ?? []).map((a) => [a.ma.id, L[a.status] ?? a.status]),
    );
  }, [plan?.abwesende]);
  // Bereits eingeteilte IDs für den MA-Picker filtern
  const eingeteilteIds = useMemo(() => {
    const s = new Set<string>();
    plan?.einteilungen.forEach((e) =>
      e.mitarbeiter.forEach((m) => s.add(m.ma.mitarbeiter_id)),
    );
    return s;
  }, [plan?.einteilungen]);

  // ─── Mutationen ─────────────────────────────────────────────────────────

  async function updateTaetigkeit(einteilungId: string, val: string) {
    await supabase
      .from("einteilungen")
      .update({ taetigkeit: val || null })
      .eq("id", einteilungId);
    await markManuell("einteilungen", einteilungId);
    refresh();
  }

  async function updateFahrzeuge(einteilungId: string, fahrzeugIds: string[]) {
    // delete-all + insert (einfach + idempotent)
    await supabase.from("einteilung_fahrzeuge").delete().eq("einteilung_id", einteilungId);
    if (fahrzeugIds.length > 0) {
      await supabase.from("einteilung_fahrzeuge").insert(
        fahrzeugIds.map((fid) => ({
          einteilung_id: einteilungId,
          fahrzeug_id: fid,
        })),
      );
    }
    await markManuell("einteilungen", einteilungId);
    refresh();
  }

  /**
   * Hebt die Abwesenheit für den geplanten Tag auf — für den Fall
   * „kommt früher aus Krankenstand/Urlaub zurück". Ohne das stünde der
   * Mitarbeiter gleichzeitig auf der Baustelle und in der Abwesend-Liste.
   * Tage mit bereits erfassten Arbeitsstunden bleiben unangetastet.
   */
  async function hebeAbwesenheitAuf(
    maIds: string[],
  ): Promise<{ entfernt: number; ausAntrag: string[] }> {
    if (maIds.length === 0 || !datum) return { entfernt: 0, ausAntrag: [] };

    // Zweite Abwesenheits-Quelle: ein genehmigter Urlaubsantrag deckt den Tag
    // ab. Den darf die Tagesplanung nicht still umschreiben (Konto-Buchung
    // hängt daran) — sonst stünde die Person nach dem Neuladen wieder als
    // abwesend da. Solche Fälle werden benannt statt heimlich übergangen.
    const { data: antraege } = await supabase
      .from("urlaubsantraege")
      .select("mitarbeiter_id")
      .in("mitarbeiter_id", maIds)
      .eq("status", "genehmigt")
      .lte("von", datum)
      .gte("bis", datum);
    const ausAntrag = Array.from(
      new Set((antraege ?? []).map((a: any) => a.mitarbeiter_id as string)),
    );
    // Diese Mitarbeiter werden NICHT angefasst. Vorher wurde ausAntrag zwar
    // berechnet, aber nie ausgeschlossen — der Urlaubstag verschwand aus
    // stunden_tage (Stundenbericht zeigte dann „Kein Eintrag" statt U),
    // während Antrag und Konto-Buchung unverändert stehen blieben.
    const anfassbar = maIds.filter((id) => !ausAntrag.includes(id));
    if (anfassbar.length === 0) return { entfernt: 0, ausAntrag };

    const { data: tage } = await supabase
      .from("stunden_tage")
      .select("id")
      .in("mitarbeiter_id", anfassbar)
      .eq("datum", datum)
      .in("tag_status", ["urlaub", "krank", "schlechtwetter", "feiertag", "berufsschule", "polierschule", "bundesheer"])
      .in("status", ["erfasst", "ma_bestaetigt"]);
    const ids = (tage ?? []).map((t: any) => t.id as string);
    if (ids.length === 0) return { entfernt: 0, ausAntrag };
    const { data: arbeit } = await supabase
      .from("stunden_taetigkeiten")
      .select("stunden_tag_id")
      .in("stunden_tag_id", ids)
      .in("art", ["baustelle", "firma"]);
    const gesperrt = new Set((arbeit ?? []).map((r: any) => r.stunden_tag_id));
    const loeschbar = ids.filter((id) => !gesperrt.has(id));
    if (loeschbar.length === 0) return { entfernt: 0, ausAntrag };
    // Markierungszeilen gehen per FK-Cascade mit.
    await supabase.from("stunden_tage").delete().in("id", loeschbar);
    return { entfernt: loeschbar.length, ausAntrag };
  }

  async function addMitarbeiter(einteilungId: string, maIds: string[]) {
    if (maIds.length === 0) return;
    const { data: inserted, error } = await supabase
      .from("einteilung_mitarbeiter")
      .insert(
        maIds.map((mid) => ({
          einteilung_id: einteilungId,
          mitarbeiter_id: mid,
        })),
      )
      .select("id");
    if (error) {
      toast({ variant: "destructive", title: "Fehler", description: error.message });
      return;
    }
    await markManuell("einteilungen", einteilungId);
    for (const r of inserted ?? []) {
      await markManuell("einteilung_mitarbeiter", (r as any).id);
    }
    // Wer eingeteilt wird, ist an dem Tag da — Abwesenheit entfernen.
    const abwesendeDavon = maIds.filter((id) => abwesendIds.has(id));
    const { entfernt, ausAntrag } = await hebeAbwesenheitAuf(abwesendeDavon);
    if (entfernt > 0) {
      toast({
        title: "Abwesenheit aufgehoben",
        description: `${entfernt === 1 ? "Ein Mitarbeiter ist" : `${entfernt} Mitarbeiter sind`} für diesen Tag wieder als anwesend eingetragen.`,
      });
    }
    if (ausAntrag.length > 0) {
      const namen = ausAntrag
        .map((id) => {
          const p = (plan?.alleMa ?? []).find((m) => m.id === id);
          return p ? `${p.nachname} ${p.vorname}` : "Mitarbeiter";
        })
        .join(", ");
      toast({
        variant: "destructive",
        title: "Genehmigter Urlaub bleibt bestehen",
        description: `${namen}: Der Urlaub ist bereits genehmigt und aufs Konto gebucht. Bitte den Antrag in der Verwaltung unter „Urlaubs-Konten" anpassen, sonst erscheint die Abwesenheit wieder.`,
      });
    }
    refresh();
  }

  /** Löscht eine Einteilung, wenn kein Mitarbeiter mehr dranhängt —
   *  im Tagesplan stehen nur belegte Baustellen. */
  async function loescheWennLeer(einteilungId: string) {
    const { data: rest } = await supabase
      .from("einteilung_mitarbeiter")
      .select("id")
      .eq("einteilung_id", einteilungId)
      .limit(1);
    if (!rest || rest.length === 0) {
      await supabase.from("einteilungen").delete().eq("id", einteilungId);
    }
  }

  async function removeMitarbeiter(emId: string, einteilungId: string) {
    await supabase.from("einteilung_mitarbeiter").delete().eq("id", emId);
    await loescheWennLeer(einteilungId);
    await markManuell("einteilungen", einteilungId);
    refresh();
  }

  async function addEinteilung(input: {
    baustelle_id: string;
    taetigkeit: string;
    mitarbeiterIds: string[];
    fahrzeugIds: string[];
  }) {
    if (input.mitarbeiterIds.length === 0) {
      toast({
        variant: "destructive",
        title: "Mindestens 1 Mitarbeiter wählen",
        description: "Im Tagesplan stehen nur Baustellen mit eingeteilten Mitarbeitern.",
      });
      return;
    }
    const { data: e, error } = await supabase
      .from("einteilungen")
      .insert({
        datum,
        baustelle_id: input.baustelle_id,
        taetigkeit: input.taetigkeit || null,
        created_by: user?.id ?? null,
      })
      .select("id")
      .single();
    if (error || !e) {
      toast({ variant: "destructive", title: "Fehler", description: error?.message });
      return;
    }
    await markManuell("einteilungen", e.id);
    if (input.mitarbeiterIds.length > 0) {
      const { data: emInserted } = await supabase
        .from("einteilung_mitarbeiter")
        .insert(
          input.mitarbeiterIds.map((mid) => ({
            einteilung_id: e.id,
            mitarbeiter_id: mid,
          })),
        )
        .select("id");
      for (const r of emInserted ?? []) {
        await markManuell("einteilung_mitarbeiter", (r as any).id);
      }
    }
    if (input.fahrzeugIds.length > 0) {
      await supabase.from("einteilung_fahrzeuge").insert(
        input.fahrzeugIds.map((fid) => ({
          einteilung_id: e.id,
          fahrzeug_id: fid,
        })),
      );
    }
    // Wie bei addMitarbeiter: wer eingeteilt wird, ist da. Ohne das stünde
    // die Person auf demselben Ausdruck gleichzeitig auf der Baustelle und
    // unter „Sonderfälle → Krank".
    const abwesendeDavon = input.mitarbeiterIds.filter((id) => abwesendIds.has(id));
    const { entfernt, ausAntrag } = await hebeAbwesenheitAuf(abwesendeDavon);
    if (entfernt > 0) {
      toast({
        title: "Abwesenheit aufgehoben",
        description: `${entfernt === 1 ? "Ein Mitarbeiter ist" : `${entfernt} Mitarbeiter sind`} für diesen Tag wieder als anwesend eingetragen.`,
      });
    }
    if (ausAntrag.length > 0) {
      toast({
        variant: "destructive",
        title: "Genehmigter Urlaub bleibt bestehen",
        description: `Bitte den Antrag in der Verwaltung unter „Urlaubs-Konten" anpassen, sonst erscheint die Abwesenheit wieder.`,
      });
    }
    refresh();
  }

  async function deleteEinteilung(einteilungId: string) {
    if (!window.confirm("Diese Einteilung wirklich entfernen?")) return;
    await supabase.from("einteilungen").delete().eq("id", einteilungId);
    refresh();
  }

  /** Bewegt eine einteilung_mitarbeiter-Zeile in eine andere Einteilung.
   *  Prüft vorher, ob der MA in der Ziel-Einteilung schon existiert — dann wird
   *  die Quell-Zeile gelöscht (statt UNIQUE-Constraint-Verletzung). */
  async function moveMitarbeiter(emId: string, neueEinteilungId: string) {
    // 1) Welcher MA ist das? Existiert er schon in der Ziel-Einteilung?
    const { data: source } = await supabase
      .from("einteilung_mitarbeiter")
      .select("mitarbeiter_id, einteilung_id")
      .eq("id", emId)
      .maybeSingle();
    if (!source) {
      refresh();
      return;
    }
    if (source.einteilung_id === neueEinteilungId) {
      // Drop auf gleiche Einteilung → no-op
      return;
    }
    const { data: existsInTarget } = await supabase
      .from("einteilung_mitarbeiter")
      .select("id")
      .eq("einteilung_id", neueEinteilungId)
      .eq("mitarbeiter_id", source.mitarbeiter_id)
      .maybeSingle();
    if (existsInTarget) {
      // MA ist schon in der Ziel-Einteilung → einfach Quell-Zeile löschen
      await supabase.from("einteilung_mitarbeiter").delete().eq("id", emId);
    } else {
      const { error } = await supabase
        .from("einteilung_mitarbeiter")
        .update({ einteilung_id: neueEinteilungId })
        .eq("id", emId);
      if (error) {
        toast({ variant: "destructive", title: "Fehler", description: error.message });
        return;
      }
      await markManuell("einteilung_mitarbeiter", emId);
    }
    // Quell-Einteilung leer geworden? → entfernen (nur belegte Baustellen)
    await loescheWennLeer(source.einteilung_id);
    await markManuell("einteilungen", neueEinteilungId);
    refresh();
  }

  /** Entfernt einen MA aus allen heutigen Einteilungen. */
  async function removeMaFromAllEinteilungenForToday(maId: string) {
    const einteilungIds = (plan?.einteilungen ?? []).map((e) => e.einteilung.id);
    if (einteilungIds.length === 0) return;
    await supabase
      .from("einteilung_mitarbeiter")
      .delete()
      .eq("mitarbeiter_id", maId)
      .in("einteilung_id", einteilungIds);
    // Leer gewordene Einteilungen entfernen (nur belegte Baustellen)
    for (const id of einteilungIds) {
      await loescheWennLeer(id);
    }
    refresh();
  }

  /** Zuteilung: MA in eine Baustelle für heute einteilen. Legt Einteilung an
   *  wenn (datum, baustelle) noch keine existiert; sonst MA dort einfügen.
   *  Entfernt vorher alte Zuteilungen des MA für heute (atomarer Wechsel). */
  async function assignMaToBaustelle(maId: string, baustelleId: string) {
    // 1) Existiert bereits Einteilung für (datum, baustelle)?
    const { data: ex } = await supabase
      .from("einteilungen")
      .select("id")
      .eq("datum", datum)
      .eq("baustelle_id", baustelleId)
      .maybeSingle();

    let einteilungId = ex?.id as string | undefined;
    if (!einteilungId) {
      const { data: neu, error } = await supabase
        .from("einteilungen")
        .insert({
          datum,
          baustelle_id: baustelleId,
          created_by: user?.id ?? null,
        })
        .select("id")
        .single();
      if (error || !neu) {
        toast({ variant: "destructive", title: "Fehler", description: error?.message });
        return;
      }
      einteilungId = neu.id;
    }
    await markManuell("einteilungen", einteilungId);

    // 2) MA aus eventuellen anderen heutigen Einteilungen entfernen (ohne Refresh dazwischen)
    // Hinweis: insert-vor-delete scheitert am UNIQUE(einteilung_id, mitarbeiter_id) beim
    // erneuten Zuweisen auf dieselbe Baustelle — daher delete+insert mit sauberem Fehler-Handling.
    const altEinteilungIds = (plan?.einteilungen ?? []).map((e) => e.einteilung.id);
    if (altEinteilungIds.length > 0) {
      const { error: delErr } = await supabase
        .from("einteilung_mitarbeiter")
        .delete()
        .eq("mitarbeiter_id", maId)
        .in("einteilung_id", altEinteilungIds);
      if (delErr) {
        toast({ variant: "destructive", title: "Umplanen fehlgeschlagen", description: delErr.message });
        refresh(); // echten Zustand aus der DB anzeigen
        return;
      }
    }

    // 3) In neue Einteilung einfügen — Insert-Fehler MUSS behandelt werden,
    // sonst ist der MA nach dem Delete komplett aus der Planung verschwunden.
    const { data: inserted, error: insErr } = await supabase
      .from("einteilung_mitarbeiter")
      .insert({
        einteilung_id: einteilungId,
        mitarbeiter_id: maId,
      })
      .select("id")
      .single();
    if (insErr || !inserted) {
      toast({
        variant: "destructive",
        title: "Einteilen fehlgeschlagen",
        description: insErr?.message ?? "Mitarbeiter konnte nicht eingeteilt werden.",
      });
      refresh(); // Daten neu laden, damit die UI den echten Zustand zeigt
      return;
    }
    await markManuell("einteilung_mitarbeiter", (inserted as any).id);
    // Alte Einteilungen des MA leer geworden? → entfernen (nur belegte Baustellen)
    for (const id of altEinteilungIds) {
      if (id !== einteilungId) await loescheWennLeer(id);
    }
    refresh();
  }

  async function saveSonstigeHinweise(text: string) {
    // WICHTIG: NUR die Notiz upserten — freigegeben_am/freigegeben_von dürfen hier
    // NICHT gesetzt werden, sonst würde das Tippen einer Notiz den halbfertigen Plan
    // veröffentlichen (RLS zeigt den Plan den MA, sobald freigegeben_am gesetzt ist).
    // Upsert überschreibt nur die mitgegebenen Spalten: bestehende Freigabe bleibt
    // erhalten, eine neue Zeile entsteht mit freigegeben_am = NULL (= nicht freigegeben).
    const { error } = await supabase.from("tagesplanung_freigaben").upsert(
      {
        datum,
        notiz: text || null,
      },
      { onConflict: "datum" },
    );
    if (error) {
      if (isSetupFehler(error)) {
        setSetupFehler(true);
        setSetupDialogOpen(true);
        return;
      }
      toast({
        variant: "destructive",
        title: "Fehler beim Speichern",
        description: error.message,
      });
      return;
    }
    refresh();
  }

  /** Kopiert alle Einteilungen vom letzten Werktag (oder Vortag) auf den aktuellen Tag.
   *  Skippt MA, die heute krank/Urlaub/SW haben — die werden in der Sonderfälle-Sektion gezeigt. */
  const [copyBusy, setCopyBusy] = useState(false);

  /** Tages-Belegung FRISCH aus der DB (nicht aus dem React-Query-Cache):
   *  bereits eingeteilte Mitarbeiter + zugeteilte Fahrzeuge + Abwesende.
   *  Schützt die Übernahme-Funktionen vor Doppelzuteilung durch stale
   *  Cache (Datumswechsel, paralleler Bearbeiter, confirm()-Blockade). */
  async function ladeTagesBelegung(): Promise<{
    maIds: Set<string>;
    fzIds: Set<string>;
    abwesend: Set<string>;
  }> {
    const [{ data: em }, { data: ef }, { data: abw }, { data: antr }] = await Promise.all([
      supabase
        .from("einteilung_mitarbeiter")
        .select("mitarbeiter_id, einteilung:einteilungen!inner(datum)")
        .eq("einteilung.datum", datum),
      supabase
        .from("einteilung_fahrzeuge")
        .select("fahrzeug_id, einteilung:einteilungen!inner(datum)")
        .eq("einteilung.datum", datum),
      supabase
        .from("stunden_tage")
        .select("mitarbeiter_id")
        .eq("datum", datum)
        .in("tag_status", ["urlaub", "krank", "schlechtwetter", "berufsschule", "polierschule", "bundesheer"]),
      supabase
        .from("urlaubsantraege")
        .select("mitarbeiter_id")
        .eq("status", "genehmigt")
        .lte("von", datum)
        .gte("bis", datum),
    ]);
    return {
      maIds: new Set(((em as any[]) ?? []).map((r) => r.mitarbeiter_id)),
      fzIds: new Set(((ef as any[]) ?? []).map((r) => r.fahrzeug_id)),
      abwesend: new Set([
        ...(((abw as any[]) ?? []).map((r) => r.mitarbeiter_id)),
        ...(((antr as any[]) ?? []).map((r) => r.mitarbeiter_id)),
      ]),
    };
  }
  async function uebernehmePlanVomVortag() {
    if (copyBusy) return;
    setCopyBusy(true);
    try {
    // Letzten Werktag mit Einteilungen finden (max. 7 Tage zurück)
    let quellDatum: string | null = null;
    let einteilungenVomQuell: any[] = [];
    for (let i = 1; i <= 7; i++) {
      const d = new Date(datum + "T00:00:00");
      d.setDate(d.getDate() - i);
      const iso = localIso(d);
      const { data } = await supabase
        .from("einteilungen")
        .select("id, baustelle_id, taetigkeit, treffpunkt, abfahrtszeit")
        .eq("datum", iso);
      if (data && data.length > 0) {
        quellDatum = iso;
        einteilungenVomQuell = data;
        break;
      }
    }
    if (!quellDatum) {
      toast({ variant: "destructive", title: "Kein Vortags-Plan gefunden" });
      return;
    }
    if (
      !window.confirm(
        `Alle ${einteilungenVomQuell.length} Einteilungen vom ${new Date(quellDatum).toLocaleDateString("de-AT")} übernehmen?`,
      )
    )
      return;

    const quellIds = einteilungenVomQuell.map((e) => e.id);
    const [{ data: ems }, { data: efs }] = await Promise.all([
      supabase
        .from("einteilung_mitarbeiter")
        .select("einteilung_id, mitarbeiter_id, rolle")
        .in("einteilung_id", quellIds),
      supabase
        .from("einteilung_fahrzeuge")
        .select("einteilung_id, fahrzeug_id")
        .in("einteilung_id", quellIds),
    ]);

    // Pro Quell-Einteilung neue Einteilung anlegen.
    // Jeder MA nur 1x/Tag: Belegung FRISCH aus der DB (stale-Cache-Schutz).
    const schonEingeteilt = (await ladeTagesBelegung()).maIds;
    let saved = 0;
    let skipped = 0;
    for (const quell of einteilungenVomQuell) {
      if (!quell.baustelle_id) {
        skipped++;
        continue;
      }
      // Existiert schon? Skip wenn ja.
      const { data: existing } = await supabase
        .from("einteilungen")
        .select("id")
        .eq("datum", datum)
        .eq("baustelle_id", quell.baustelle_id)
        .maybeSingle();
      if (existing) {
        skipped++;
        continue;
      }
      // MA übernehmen — abwesende UND bereits eingeteilte überspringen.
      // Bleibt NIEMAND übrig → Baustelle gar nicht anlegen (nur belegte
      // Baustellen im Tagesplan).
      const maForQuell = (ems ?? [])
        .filter((m: any) => m.einteilung_id === quell.id)
        .filter((m: any) => !abwesendIds.has(m.mitarbeiter_id))
        .filter((m: any) => !schonEingeteilt.has(m.mitarbeiter_id));
      if (maForQuell.length === 0) {
        skipped++;
        continue;
      }

      const { data: neu } = await supabase
        .from("einteilungen")
        .insert({
          datum,
          baustelle_id: quell.baustelle_id,
          taetigkeit: quell.taetigkeit,
          treffpunkt: quell.treffpunkt,
          abfahrtszeit: quell.abfahrtszeit,
          created_by: user?.id ?? null,
        })
        .select("id")
        .single();
      if (!neu) continue;

      await supabase.from("einteilung_mitarbeiter").insert(
        maForQuell.map((m: any) => ({
          einteilung_id: neu.id,
          mitarbeiter_id: m.mitarbeiter_id,
          rolle: m.rolle,
        })),
      );
      maForQuell.forEach((m: any) => schonEingeteilt.add(m.mitarbeiter_id));
      // Fahrzeuge übernehmen
      const fzForQuell = (efs ?? []).filter((f: any) => f.einteilung_id === quell.id);
      if (fzForQuell.length > 0) {
        await supabase.from("einteilung_fahrzeuge").insert(
          fzForQuell.map((f: any) => ({
            einteilung_id: neu.id,
            fahrzeug_id: f.fahrzeug_id,
          })),
        );
      }
      saved++;
    }
    toast({
      title: `${saved} Einteilungen übernommen`,
      description: skipped > 0 ? `${skipped} übersprungen (bereits vorhanden oder ohne Mitarbeiter)` : undefined,
    });
    refresh();
    } finally {
      setCopyBusy(false);
    }
  }

  /** Übernimmt die interne Jahresplanung (Arbeitsplanung-Matrix) für DIESEN
   *  Tag als Vorlage in die Tagesplanung. Beide Seiten bleiben sonst
   *  unabhängig. Skippt abwesende MA und Baustellen, die heute schon eine
   *  Einteilung haben. */
  async function uebernehmeAusJahresplanung() {
    if (copyBusy) return;
    setCopyBusy(true);
    try {
      const { data: jpEinteilungen } = await supabase
        .from("jahresplan_einteilungen")
        .select("id, baustelle_id, taetigkeit")
        .eq("datum", datum);
      if (!jpEinteilungen || jpEinteilungen.length === 0) {
        toast({
          variant: "destructive",
          title: "Keine Jahresplanung für diesen Tag",
        });
        return;
      }
      if (
        !window.confirm(
          `${jpEinteilungen.length} Einteilung${jpEinteilungen.length === 1 ? "" : "en"} aus der Jahresplanung für den ${new Date(datum).toLocaleDateString("de-AT")} übernehmen?`,
        )
      )
        return;

      const jpIds = jpEinteilungen.map((e) => e.id);
      const [{ data: jms }, { data: jfs }] = await Promise.all([
        supabase
          .from("jahresplan_mitarbeiter")
          .select("einteilung_id, mitarbeiter_id")
          .in("einteilung_id", jpIds),
        supabase
          .from("jahresplan_fahrzeuge")
          .select("einteilung_id, fahrzeug_id")
          .in("einteilung_id", jpIds),
      ]);

      // Jeder MA nur 1x/Tag: Belegung FRISCH aus der DB (stale-Cache-Schutz).
      const schonEingeteilt = (await ladeTagesBelegung()).maIds;
      let saved = 0;
      let skipped = 0;
      for (const jp of jpEinteilungen) {
        if (!jp.baustelle_id) {
          skipped++;
          continue;
        }
        // Existiert für (Tag, Baustelle) schon eine Einteilung? Dann skippen.
        const { data: existing } = await supabase
          .from("einteilungen")
          .select("id")
          .eq("datum", datum)
          .eq("baustelle_id", jp.baustelle_id)
          .maybeSingle();
        if (existing) {
          skipped++;
          continue;
        }
        // MA übernehmen — abwesende UND bereits eingeteilte überspringen.
        // Bleibt NIEMAND übrig → Baustelle gar nicht anlegen (nur belegte
        // Baustellen im Tagesplan).
        const maForJp = (jms ?? [])
          .filter((m: any) => m.einteilung_id === jp.id)
          .filter((m: any) => !abwesendIds.has(m.mitarbeiter_id))
          .filter((m: any) => !schonEingeteilt.has(m.mitarbeiter_id));
        if (maForJp.length === 0) {
          skipped++;
          continue;
        }

        const { data: neu } = await supabase
          .from("einteilungen")
          .insert({
            datum,
            baustelle_id: jp.baustelle_id,
            taetigkeit: jp.taetigkeit,
            created_by: user?.id ?? null,
          })
          .select("id")
          .single();
        if (!neu) continue;

        await supabase.from("einteilung_mitarbeiter").insert(
          maForJp.map((m: any) => ({
            einteilung_id: neu.id,
            mitarbeiter_id: m.mitarbeiter_id,
          })),
        );
        maForJp.forEach((m: any) => schonEingeteilt.add(m.mitarbeiter_id));
        // Fahrzeuge übernehmen
        const fzForJp = (jfs ?? []).filter((f: any) => f.einteilung_id === jp.id);
        if (fzForJp.length > 0) {
          await supabase.from("einteilung_fahrzeuge").insert(
            fzForJp.map((f: any) => ({
              einteilung_id: neu.id,
              fahrzeug_id: f.fahrzeug_id,
            })),
          );
        }
        saved++;
      }
      toast({
        title: `${saved} Einteilung${saved === 1 ? "" : "en"} aus Jahresplanung übernommen`,
        description:
          skipped > 0 ? `${skipped} übersprungen (bereits vorhanden oder ohne Mitarbeiter)` : undefined,
      });
      refresh();
    } finally {
      setCopyBusy(false);
    }
  }

  /** Vorgabe: Tagesplanung aus der Polierplanung ableiten
   *  (Poliereinsatz → Mitarbeiter → Tagesplanung). Liest die am gewählten
   *  Tag aktiven Poliereinsatz-Zeiträume und legt je Baustelle eine
   *  Einteilung mit den aktiven Mitarbeitern der Partie an. */
  async function uebernehmeAusPolierplanung() {
    if (copyBusy) return;
    // Wochenende/Feiertag: bewusste Rückfrage — normalerweise plant man
    // keine Arbeitstage am Sa/So oder Feiertag.
    if (!isWerktag(datum) || feiertagAt(datum)) {
      if (
        !window.confirm(
          `${new Date(datum).toLocaleDateString("de-AT")} ist ein arbeitsfreier Tag (Wochenende/Feiertag). Trotzdem aus der Polierplanung übernehmen?`,
        )
      )
        return;
    }
    setCopyBusy(true);
    try {
      // Gemeinsamer Helfer — dieselbe Partie→Baustelle-Paarung, die auch die
      // Vorbelegung in der Stundenerfassung und „Mein Tag" verwenden. Bei
      // mehreren laufenden Zeiträumen gewinnt der früher begonnene; er gilt
      // als Hauptbaustelle der Partie.
      const paare = await getPoliereinsatzPaareFuerTag(datum);
      // Je Baustelle ALLE dort geplanten Partien sammeln. Zwei Fälle, die
      // vorher unter den Tisch fielen:
      //  - eine Partie hat mehrere BVH am Tag  → jedes BVH wird angelegt
      //  - mehrere Partien auf einer Baustelle → alle Leute kommen hin
      const partienJeBaustelle = new Map<string, string[]>();
      for (const pa of paare) {
        if (!partienJeBaustelle.has(pa.baustelle_id)) {
          partienJeBaustelle.set(pa.baustelle_id, []);
        }
        const l = partienJeBaustelle.get(pa.baustelle_id)!;
        if (!l.includes(pa.partie_id)) l.push(pa.partie_id);
      }
      const zeitraeume = Array.from(partienJeBaustelle.entries()).map(
        ([baustelle_id, partie_ids]) => ({ baustelle_id, partie_ids }),
      );
      if (zeitraeume.length === 0) {
        toast({
          variant: "destructive",
          title: "Keine Polierplanung für diesen Tag",
        });
        return;
      }
      if (
        !window.confirm(
          `${zeitraeume.length} Baustelle${zeitraeume.length === 1 ? "" : "n"} aus der Polierplanung für den ${new Date(datum).toLocaleDateString("de-AT")} übernehmen? Die Mitarbeiter der jeweiligen Partie werden eingeteilt — hat eine Partie an dem Tag mehrere BVH, kommt sie auf alle.`,
        )
      )
        return;

      // Tages-Belegung FRISCH aus der DB — nicht aus dem evtl. veralteten
      // React-Query-Cache (Datumswechsel, paralleler Bearbeiter).
      const belegung = await ladeTagesBelegung();

      // Aktive Mitarbeiter je Partie (abwesende + nicht-einteilbare überspringen)
      const { data: alleProfile } = await supabase
        .from("profiles")
        .select("id, partie_id, is_active, in_tagesplanung" as "*");
      const maByPartie = new Map<string, string[]>();
      ((alleProfile as any[]) ?? [])
        .filter((p) => p.is_active !== false && p.partie_id && p.in_tagesplanung !== false)
        .filter((p) => !belegung.abwesend.has(p.id))
        .forEach((p) => {
          if (!maByPartie.has(p.partie_id)) maByPartie.set(p.partie_id, []);
          maByPartie.get(p.partie_id)!.push(p.id);
        });

      // Stamm-Fahrzeuge je Partie — kommen automatisch mit auf die Baustelle.
      const { data: alleFahrzeuge } = await supabase
        .from("fahrzeuge")
        .select("id, partie_id, aktiv" as "*");
      const fzByPartie = new Map<string, string[]>();
      ((alleFahrzeuge as any[]) ?? [])
        .filter((f) => f.aktiv !== false && f.partie_id)
        .forEach((f) => {
          if (!fzByPartie.has(f.partie_id)) fzByPartie.set(f.partie_id, []);
          fzByPartie.get(f.partie_id)!.push(f.id);
        });

      // Ein Mitarbeiter DARF an einem Tag auf mehreren BVH stehen — genau
      // das war der Wunsch („Gerüst abholen, anschließend Millesistraße").
      // Die Übernahme bringt ihn deshalb auf jede Baustelle seiner Partie.
      //
      // Bestand des Tages EINMAL laden: vorher fragte die Schleife je
      // Baustelle vier Mal einzeln nach. Bei zehn BVH dauerte die Übernahme
      // dadurch mehrere Sekunden, und wer die Seite in der Zwischenzeit
      // verließ, hinterließ eine halb gefüllte Zeile.
      const [{ data: bestandE }, { data: bestandM }, { data: bestandF }] = await Promise.all([
        supabase.from("einteilungen").select("id, baustelle_id").eq("datum", datum),
        supabase
          .from("einteilung_mitarbeiter")
          .select("einteilung_id, mitarbeiter_id, einteilung:einteilungen!inner(datum)")
          .eq("einteilung.datum", datum),
        supabase
          .from("einteilung_fahrzeuge")
          .select("einteilung_id, fahrzeug_id, einteilung:einteilungen!inner(datum)")
          .eq("einteilung.datum", datum),
      ]);
      const einteilungJeBaustelle = new Map<string, string>();
      ((bestandE as any[]) ?? []).forEach((e) => {
        if (e.baustelle_id && !einteilungJeBaustelle.has(e.baustelle_id)) {
          einteilungJeBaustelle.set(e.baustelle_id, e.id);
        }
      });
      const maJeEinteilung = new Map<string, Set<string>>();
      ((bestandM as any[]) ?? []).forEach((r) => {
        if (!maJeEinteilung.has(r.einteilung_id)) maJeEinteilung.set(r.einteilung_id, new Set());
        maJeEinteilung.get(r.einteilung_id)!.add(r.mitarbeiter_id);
      });
      const fzJeEinteilung = new Map<string, Set<string>>();
      ((bestandF as any[]) ?? []).forEach((r) => {
        if (!fzJeEinteilung.has(r.einteilung_id)) fzJeEinteilung.set(r.einteilung_id, new Set());
        fzJeEinteilung.get(r.einteilung_id)!.add(r.fahrzeug_id);
      });

      let saved = 0;
      let ergaenzt = 0;
      let ohneMa = 0;
      let fehler = 0;
      for (const z of zeitraeume) {
        // Alle Leute aller dort geplanten Partien — ohne Abwesende.
        const maIds = Array.from(
          new Set(z.partie_ids.flatMap((pid) => maByPartie.get(pid) ?? [])),
        );
        if (maIds.length === 0) {
          ohneMa++;
          continue;
        }
        const fzAllePartien = Array.from(
          new Set(z.partie_ids.flatMap((pid) => fzByPartie.get(pid) ?? [])),
        );

        // Gibt es für (Tag, Baustelle) schon eine Einteilung, wird sie
        // ERGÄNZT statt übersprungen — sonst fehlt die zweite Partie, die
        // auf derselben Baustelle geplant ist.
        let einteilungId = einteilungJeBaustelle.get(z.baustelle_id);
        const istNeu = !einteilungId;

        if (!einteilungId) {
          const { data: neu } = await supabase
            .from("einteilungen")
            .insert({
              datum,
              baustelle_id: z.baustelle_id,
              created_by: user?.id ?? null,
            })
            .select("id")
            .single();
          if (!neu) {
            fehler++;
            continue;
          }
          einteilungId = neu.id;
          einteilungJeBaustelle.set(z.baustelle_id, neu.id);
        }

        // Nur fehlende Personen/Fahrzeuge nachtragen — wer schon auf der
        // Zeile steht, bleibt unberührt (kein Doppeleintrag, keine
        // Verletzung des UNIQUE-Index).
        const habenMa = maJeEinteilung.get(einteilungId) ?? new Set<string>();
        const habenFz = fzJeEinteilung.get(einteilungId) ?? new Set<string>();
        const neueMa = maIds.filter((mid) => !habenMa.has(mid));
        const neueFz = fzAllePartien.filter((fid) => !habenFz.has(fid));

        if (neueMa.length > 0) {
          const { error: emErr } = await supabase.from("einteilung_mitarbeiter").insert(
            neueMa.map((mid) => ({
              einteilung_id: einteilungId,
              mitarbeiter_id: mid,
            })),
          );
          if (emErr) {
            // Frisch angelegte, leer gebliebene Hülle wieder entfernen.
            if (istNeu) {
              await supabase.from("einteilungen").delete().eq("id", einteilungId);
              einteilungJeBaustelle.delete(z.baustelle_id);
            }
            fehler++;
            continue;
          }
          maJeEinteilung.set(einteilungId, new Set([...habenMa, ...neueMa]));
        } else if (istNeu) {
          // Kann nicht passieren (maIds war nicht leer), aber sicher ist sicher.
          await supabase.from("einteilungen").delete().eq("id", einteilungId);
          ohneMa++;
          continue;
        }

        if (neueFz.length > 0) {
          const { error: efErr } = await supabase.from("einteilung_fahrzeuge").insert(
            neueFz.map((fid) => ({
              einteilung_id: einteilungId,
              fahrzeug_id: fid,
            })),
          );
          if (efErr) fehler++;
          else fzJeEinteilung.set(einteilungId, new Set([...habenFz, ...neueFz]));
        }

        if (istNeu) saved++;
        else if (neueMa.length > 0 || neueFz.length > 0) ergaenzt++;
      }
      const hinweise = [
        ergaenzt > 0 ? `${ergaenzt} bestehende Baustelle${ergaenzt === 1 ? "" : "n"} ergänzt` : "",
        ohneMa > 0
          ? `${ohneMa} ohne Mitarbeiter (alle abwesend) — nicht angelegt`
          : "",
        fehler > 0 ? `${fehler} mit Fehler` : "",
      ].filter(Boolean);
      toast({
        variant: fehler > 0 ? "destructive" : undefined,
        title: `${saved} Baustelle${saved === 1 ? "" : "n"} aus Polierplanung übernommen`,
        description: hinweise.length ? hinweise.join(" · ") : undefined,
      });
      refresh();
    } finally {
      setCopyBusy(false);
    }
  }

  function pdfFilename(): string {
    return `Arbeitseinteilung_${datum}.pdf`;
  }
  function pdfTeilenText(): string {
    return `Arbeitseinteilung ${fmtHeaderDatum(datum)}`;
  }

  /** Lädt die Tagesplanung als PDF herunter. */
  function downloadPdf() {
    if (!plan) {
      toast({ variant: "destructive", title: "Plan noch nicht geladen" });
      return;
    }
    const doc = makeTagesplanungPdf(plan);
    const blob = doc.output("blob");
    downloadDatei(blob, pdfFilename());
    toast({ title: "PDF heruntergeladen" });
  }

  /** Teilt die Tagesplanung via WhatsApp — als BILD (PNG): zeigt im Chat
   *  eine echte Vorschau statt eines PDF-Datei-Symbols.
   *  - Mobile/Devices mit Native Share API: System-Share-Sheet → 1-Klick
   *  - Desktop ohne Native Share: Auswahl-Dialog mit zwei Pfaden
   *    (Direkt-Download für Drag&Drop vs. Cloud-Link). */
  async function teilePdf() {
    if (!plan) {
      toast({ variant: "destructive", title: "Plan noch nicht geladen" });
      return;
    }
    const blob = await makeTagesplanungBild(plan);
    const payload: TeilenInput = {
      blob,
      filename: `Arbeitseinteilung_${datum}.png`,
      text: pdfTeilenText(),
      mime: "image/png",
    };

    // 1) Native Share zuerst probieren (Mobile, manche Desktops)
    const file = new File([blob], payload.filename, { type: "image/png" });
    if ((navigator as any).canShare?.({ files: [file] })) {
      try {
        await (navigator as any).share({
          files: [file],
          title: payload.text,
          text: payload.text,
        });
        toast({ title: "Geteilt" });
        return;
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
        // Sonst: Fallback auf Auswahl-Dialog
      }
    }

    // 2) Auswahl-Dialog öffnen (Desktop-Standard-Pfad)
    setSharePayload(payload);
  }

  /** Direkt-Download-Pfad (PDF im Chat per Drag & Drop). */
  function shareDirekt() {
    if (!sharePayload) return;
    teilePdfDirektDownload(sharePayload);
    setSharePayload(null);
    toast({
      title: "Bild heruntergeladen",
      description:
        "WhatsApp Web ist offen — ziehe das Bild aus dem Downloads-Ordner in den Chat.",
      duration: 8000,
    });
  }

  /** Link-Pfad (PDF in Storage, signed URL als WhatsApp-Text). */
  async function shareLink() {
    if (!sharePayload) return;
    const payload = sharePayload;
    setSharePayload(null);
    const r = await teilePdfViaLink(payload);
    if (r.mode === "url" && r.ok) {
      toast({
        title: "WhatsApp Web geöffnet",
        description:
          "Chat wählen und Senden — der Empfänger bekommt einen Link zum Bild.",
      });
    } else if (r.mode === "missing-bucket") {
      setSetupDialogOpen(true);
      toast({
        variant: "destructive",
        title: "Storage-Bucket fehlt",
        description:
          "PDF wurde heruntergeladen. Bitte einmaliges DB-Setup ausführen.",
      });
    } else if (r.mode === "download") {
      toast({
        variant: "destructive",
        title: "Upload fehlgeschlagen",
        description:
          "PDF wurde heruntergeladen — bitte manuell in WhatsApp ziehen.",
      });
    }
  }

  /** Baustellen des Tages ohne hinterlegte Unterweisung — dort bekäme
   *  niemand eine Aufforderung. Vor dem Freigeben sichtbar machen. */
  const [ohneUnterweisung, setOhneUnterweisung] = useState<
    { id: string; name: string }[] | null
  >(null);
  const [legeAn, setLegeAn] = useState<string | null>(null);

  async function standardUnterweisungAnlegen(baustelleId: string) {
    setLegeAn(baustelleId);
    const { data: ev, error } = await supabase
      .from("evaluierungen")
      // Seit 02.12.2026 (E. Egger) die SiGe-Evaluierung „Baustelle“ statt der
      // alten Checkliste. Sie geht wie jede neue Unterweisung erst an die
      // Eingeteilten, wenn der Bauleiter sie ausgefüllt und unterschrieben hat
      // (freigegeben_am null, J. Maurer 27.10.) — ein leeres Formular soll
      // niemand unterschreiben.
      .insert({
        baustelle_id: baustelleId,
        datum: todayIso(),
        typ: STANDARD_UNTERWEISUNG_TYP,
        checkliste: {},
        abgeschlossen: false,
        freigegeben_am: null,
      } as any)
      .select("id")
      .single();
    if (!error && ev) {
      // Gemeinsamer Weg — räumt offene Zuteilungen einer vorigen Unterweisung auf.
      await setzePflichtUnterweisung(baustelleId, (ev as { id: string }).id);
    }
    setLegeAn(null);
    if (error) {
      toast({ variant: "destructive", title: "Fehler", description: error.message });
      return;
    }
    setOhneUnterweisung((prev) => (prev ?? []).filter((x) => x.id !== baustelleId));
    refresh();
  }

  async function freigeben(trotzdem = false) {
    if (!trotzdem) {
      const fehlend = new Map<string, string>();
      for (const e of plan?.einteilungen ?? []) {
        if (e.baustelle && !e.baustelle.pflicht_evaluierung_id) {
          fehlend.set(e.baustelle.id, e.baustelle.bvh_name);
        }
      }
      if (fehlend.size > 0) {
        setOhneUnterweisung([...fehlend].map(([id, name]) => ({ id, name })));
        return;
      }
    }
    setOhneUnterweisung(null);
    const { error } = await supabase.from("tagesplanung_freigaben").upsert(
      {
        datum,
        freigegeben_am: new Date().toISOString(),
        freigegeben_von: user?.id ?? null,
        notiz: plan?.freigabe?.notiz ?? null,
      },
      { onConflict: "datum" },
    );
    if (error) {
      if (isSetupFehler(error)) {
        setSetupFehler(true);
        setSetupDialogOpen(true);
        return;
      }
      toast({ variant: "destructive", title: "Fehler", description: error.message });
      return;
    }
    setSetupFehler(false);
    toast({ title: "Plan für " + fmtHeaderDatum(datum) + " freigegeben" });
    refresh();
  }

  async function freigabeZuruecknehmen() {
    if (
      !window.confirm(
        "Freigabe zurücknehmen? Die Mitarbeiter sehen den Plan dieses Tages dann nicht mehr.",
      )
    )
      return;
    // Kein DELETE: die Zeile trägt auch die "Sonstigen Hinweise" (notiz), die bei
    // einer Rücknahme erhalten bleiben müssen. Es wird nur die Freigabe-Markierung
    // entfernt — RLS versteckt den Plan, sobald freigegeben_am NULL ist.
    const { error } = await supabase
      .from("tagesplanung_freigaben")
      .update({ freigegeben_am: null, freigegeben_von: null })
      .eq("datum", datum);
    if (error) {
      toast({ variant: "destructive", title: "Fehler", description: error.message });
      return;
    }
    toast({ title: "Freigabe zurückgenommen" });
    refresh();
  }

  // Freigegeben nur, wenn freigegeben_am gesetzt ist — die bloße Existenz der
  // Zeile (z. B. durch eine gespeicherte Notiz) zählt NICHT als Freigabe.
  const freigegeben = !!plan?.freigabe?.freigegeben_am;

  // ─── Drag & Drop ────────────────────────────────────────────────────────

  const [dragActive, setDragActive] = useState<{ name: string; emId: string; fromEinteilungId: string } | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
  );

  const onDragStart = (e: DragStartEvent) => {
    const data = e.active.data.current as
      | { type: "ma"; emId: string; einteilungId: string; name: string }
      | undefined;
    if (data?.type === "ma") {
      setDragActive({ name: data.name, emId: data.emId, fromEinteilungId: data.einteilungId });
    }
  };

  const onDragEnd = async (e: DragEndEvent) => {
    setDragActive(null);
    const active = e.active.data.current as any;
    const over = e.over?.data.current as any;
    if (!active || !over) return;
    if (active.type !== "ma" || over.type !== "zeile") return;
    if (active.einteilungId === over.einteilungId) return;
    await moveMitarbeiter(active.emId, over.einteilungId);
  };

  // ─── Render ─────────────────────────────────────────────────────────────

  // Bearbeiten der Tagesplanung dürfen Bauleiter/Büro/GF (tagesplanung.edit).
  // Reine Mitarbeiter sehen ihren Plan in „Mein Tag".
  if (!hasPermission("tagesplanung.edit")) {
    return (
      <div className="text-center py-16 text-sm text-muted-foreground">
        Die Tagesplanung ist der Bauleitung/dem Büro vorbehalten. Deine
        Einteilung findest du unter „Mein Tag".
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Tagesplanung" />

      {ohneUnterweisung && (
        <Dialog open onOpenChange={(o) => !o && setOhneUnterweisung(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Unterweisung fehlt</DialogTitle>
              <DialogDescription>
                Für diese Baustellen ist keine Unterweisung hinterlegt. Die eingeteilten
                Mitarbeiter bekämen keine Aufforderung. Mit einem Klick die Evaluierung
                „Baustelle (SiGe)“ anlegen — der Bauleiter füllt sie bei der Baustelle im
                Reiter Evaluierung aus und unterschreibt, dann geht sie an die Eingeteilten.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              {ohneUnterweisung.map((bst) => (
                <div key={bst.id} className="flex items-center justify-between gap-2 border rounded-md p-2 text-sm">
                  <span className="font-medium truncate">{bst.name}</span>
                  <Button
                    size="sm"
                    className="h-9 shrink-0"
                    disabled={legeAn === bst.id}
                    onClick={() => standardUnterweisungAnlegen(bst.id)}
                  >
                    {legeAn === bst.id ? "…" : "Standard anlegen"}
                  </Button>
                </div>
              ))}
              {ohneUnterweisung.length === 0 && (
                <div className="text-sm text-emerald-700">Alle Baustellen haben jetzt eine Unterweisung.</div>
              )}
            </div>
            <div className="flex gap-2 justify-end pt-2">
              <Button variant="ghost" onClick={() => freigeben(true)}>
                Ohne Unterweisung freigeben
              </Button>
              <Button disabled={ohneUnterweisung.length > 0} onClick={() => freigeben(true)}>
                Jetzt freigeben
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
      {/* Setup-Banner: Tabelle tagesplanung_freigaben fehlt in der Cloud-DB */}
      {setupFehler && (
        <div className="print:hidden rounded-md border border-amber-300 bg-amber-50 p-3 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-amber-700 mt-0.5 flex-none" />
          <div className="flex-1 text-sm">
            <div className="font-semibold text-amber-900">
              Einmaliges DB-Setup nötig
            </div>
            <div className="text-amber-800">
              „Plan freigeben" und WhatsApp-Sharing brauchen eine Tabelle bzw.
              einen Storage-Bucket, die noch nicht in der Cloud-DB angelegt sind.
            </div>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="border-amber-400 bg-white text-amber-900 hover:bg-amber-100"
            onClick={() => setSetupDialogOpen(true)}
          >
            Setup anzeigen
          </Button>
        </div>
      )}

      <SetupSqlDialog
        open={setupDialogOpen}
        onOpenChange={setSetupDialogOpen}
      />

      <WhatsAppShareDialog
        payload={sharePayload}
        onClose={() => setSharePayload(null)}
        onDirekt={shareDirekt}
        onLink={shareLink}
      />

      {/* Control-Bar (print:hidden) */}
      <div className="flex items-center justify-between gap-2 print:hidden flex-wrap">
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            className="h-10 w-10"
            onClick={() => setDatum(moveDate(datum, -1))}
            aria-label="Tag zurück"
          >
            <ChevronLeft className="h-5 w-5" />
          </Button>
          <Input
            type="date"
            value={datum}
            onChange={(e) => setDatum(e.target.value)}
            className="w-40 h-10 text-center font-medium"
          />
          <Button
            variant="outline"
            size="icon"
            className="h-10 w-10"
            onClick={() => setDatum(moveDate(datum, 1))}
            aria-label="Tag vor"
          >
            <ChevronRight className="h-5 w-5" />
          </Button>
          <Button
            size="sm"
            variant={datum === todayIso() ? "default" : "outline"}
            onClick={() => setDatum(todayIso())}
          >
            Heute
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setDatum(moveDate(todayIso(), 1))}
          >
            Morgen
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={uebernehmePlanVomVortag}
            disabled={copyBusy || isLoading || !plan}
          >
            <Copy className="h-4 w-4 mr-1.5" /> Plan vom Vortag
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={uebernehmeAusPolierplanung}
            disabled={copyBusy || isLoading || !plan}
            title="Baustellen + Partie-Mitarbeiter aus der Polierplanung übernehmen"
          >
            <Users className="h-4 w-4 mr-1.5" /> Aus Polierplanung
          </Button>
          {/* „Aus Jahresplanung" entfernt: Einsätze werden seit der
              Umstellung ausschließlich im Poliereinsatz geplant, in
              jahresplan_einteilungen schreibt nichts mehr. Der Knopf hätte
              für jeden künftigen Tag „nichts gefunden" gemeldet und den
              Eindruck erweckt, es sei nichts geplant. „Aus Polierplanung"
              daneben macht genau das, was er versprach. */}
          <Button variant="outline" size="sm" onClick={downloadPdf}>
            <Download className="h-4 w-4 mr-1.5" /> PDF
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={teilePdf}
            className="border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
          >
            <Share2 className="h-4 w-4 mr-1.5" /> WhatsApp
          </Button>
          <Button variant="outline" size="sm" onClick={() => window.print()}>
            <Printer className="h-4 w-4 mr-1.5" /> Drucken
          </Button>
          {freigegeben ? (
            <>
              <span className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-800 px-2">
                <CheckCircle2 className="h-4 w-4" />
                Freigegeben
              </span>
              {darfFreigeben && (
                <Button
                  size="sm"
                  variant="outline"
                  className="border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                  onClick={freigabeZuruecknehmen}
                >
                  <Undo2 className="h-4 w-4 mr-1.5" />
                  Freigabe zurücknehmen
                </Button>
              )}
            </>
          ) : darfFreigeben ? (
            <Button size="sm" onClick={() => freigeben()}>
              <Send className="h-4 w-4 mr-1.5" /> Plan freigeben
            </Button>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground px-2">
              <Lock className="h-4 w-4" />
              Noch nicht freigegeben — Freigabe durch das Büro
            </span>
          )}
        </div>
      </div>

      {/* Tab-Switch zwischen Baustellen-Sicht und Mitarbeiter-Sicht */}
      <div className="flex items-center gap-2 print:hidden">
        <Button
          variant={view === "baustellen" ? "default" : "outline"}
          size="sm"
          onClick={() => setView("baustellen")}
          className="flex-1 sm:flex-none"
        >
          <ClipboardList className="h-4 w-4 mr-1.5" /> Baustellen
        </Button>
        <Button
          variant={view === "mitarbeiter" ? "default" : "outline"}
          size="sm"
          onClick={() => setView("mitarbeiter")}
          className="flex-1 sm:flex-none"
        >
          <Users className="h-4 w-4 mr-1.5" /> Alle Mitarbeiter
        </Button>
      </div>

      {/* Mitarbeiter-Sicht (nur sichtbar wenn view='mitarbeiter') */}
      {view === "mitarbeiter" && (
        <div className="print:hidden">
          <MitarbeiterSicht
            plan={plan ?? null}
            alleBaustellen={allBaustellen}
            partienById={Object.fromEntries((plan?.partien ?? []).map((p) => [p.id, p]))}
            onAssign={assignMaToBaustelle}
            onRemove={removeMaFromAllEinteilungenForToday}
          />
        </div>
      )}

      {/* Word-Layout-Block — mit DndContext für MA-Drag&Drop zwischen Zeilen.
          Auf Bildschirm nur sichtbar wenn view='baustellen', beim Drucken IMMER sichtbar. */}
      <DndContext sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd}>
      <div
        className={`bg-white p-6 sm:p-8 border print:border-0 print:p-0 mx-auto ${view === "mitarbeiter" ? "hidden print:block" : ""}`}
        style={{
          fontFamily: '"Times New Roman", Times, serif',
          maxWidth: "210mm",
        }}
      >
        {/* Titel-Box */}
        <div className="border-2 border-black py-2 px-4 text-center mb-6">
          <div
            className="text-2xl font-bold"
            style={{ fontStyle: "italic", textDecoration: "underline" }}
          >
            Arbeitseinteilung Zimmerei
          </div>
        </div>

        {/* Datum */}
        <div className="text-center mb-4">
          <span
            className="text-xl font-bold"
            style={{ textDecoration: "underline" }}
          >
            {fmtHeaderDatum(datum)}
          </span>
        </div>

        {/* Tabelle im Word-Look */}
        <table
          className="w-full"
          style={{
            borderCollapse: "collapse",
            border: "1px solid black",
          }}
        >
          <thead>
            <tr>
              <th style={th()}>
                <span style={{ fontStyle: "italic", textDecoration: "underline" }}>
                  BVH:
                </span>
              </th>
              <th style={{ ...th(), width: "20%" }}>
                <span style={{ fontStyle: "italic", textDecoration: "underline" }}>
                  Fahrz.
                </span>
              </th>
              <th style={{ ...th(), width: "18%" }}>
                <span style={{ fontStyle: "italic", textDecoration: "underline" }}>
                  Tätigkeit
                </span>
              </th>
              <th style={{ ...th(), width: "37%" }}>
                <span style={{ fontStyle: "italic", textDecoration: "underline" }}>
                  Mitarbeiter
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            {(plan?.einteilungen ?? []).map((e) => (
              <EinteilungsZeile
                key={e.einteilung.id}
                e={e}
                allFahrzeuge={allFahrzeuge}
                alleMa={plan?.alleMa ?? []}
                taetigkeitenStamm={taetigkeitenStamm}
                abwesendIds={abwesendIds}
                abwesendGrund={abwesendGrund}
                eingeteilteIds={eingeteilteIds}
                onTaetigkeit={updateTaetigkeit}
                onFahrzeuge={updateFahrzeuge}
                onAddMa={addMitarbeiter}
                onRemoveMa={removeMitarbeiter}
                onDelete={deleteEinteilung}
              />
            ))}
            {(plan?.einteilungen?.length ?? 0) === 0 && !isLoading && (
              <tr>
                <td
                  colSpan={4}
                  className="py-4 text-center text-muted-foreground"
                  style={td()}
                >
                  Noch keine Einteilungen für diesen Tag.
                </td>
              </tr>
            )}
          </tbody>
        </table>

        <div className="mt-3 print:hidden">
          <AddEinteilungDialog
            baustellen={allBaustellen}
            fahrzeuge={allFahrzeuge}
            alleMa={plan?.alleMa ?? []}
            abwesendIds={abwesendIds}
            abwesendGrund={abwesendGrund}
            eingeteilteIds={eingeteilteIds}
            onAdd={addEinteilung}
          />
        </div>

        {/* Sonderfälle */}
        <div className="mt-6">
          <SonderfaelleBlock
            abwesende={plan?.abwesende ?? []}
            notiz={plan?.freigabe?.notiz ?? ""}
            onNotizChange={saveSonstigeHinweise}
          />
        </div>

        {/* Footer mit Freigabe-Info (auch beim Druck sichtbar) */}
        {freigegeben && (
          <div
            className="mt-6 text-xs text-center"
            style={{ fontStyle: "italic" }}
          >
            Plan freigegeben am{" "}
            {/* freigegeben_am ist hier garantiert gesetzt (siehe `freigegeben`) */}
            {new Date(plan!.freigabe!.freigegeben_am!).toLocaleString("de-AT", {
              day: "2-digit",
              month: "2-digit",
              year: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            })}
          </div>
        )}
      </div>
      <DragOverlay>
        {dragActive ? (
          <div className="bg-primary text-primary-foreground px-2 py-1 rounded shadow-lg text-sm font-medium">
            {dragActive.name}
          </div>
        ) : null}
      </DragOverlay>
      </DndContext>

      {/* Print-Styles */}
      <style>{`
        @media print {
          @page { size: A4 portrait; margin: 10mm; }
          body { background: white !important; }
          .print\\:hidden, header, nav { display: none !important; }
        }
      `}</style>
    </div>
  );
}

// ─── Setup-Dialog: SQL-Anweisung zum einmaligen Cloud-DB-Setup ─────────

const SETUP_SQL = `-- Einmaliges Setup für „Plan freigeben" + WhatsApp-Sharing.
-- Kann gefahrlos mehrfach ausgeführt werden (idempotent).

-- 1) Tabelle für Plan-Freigaben + „sonstige Hinweise"
-- freigegeben_am ist NULLABLE ohne Default: NULL = nur Notiz, Plan NICHT freigegeben.
CREATE TABLE IF NOT EXISTS public.tagesplanung_freigaben (
  datum date PRIMARY KEY,
  freigegeben_am timestamptz,
  freigegeben_von uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  notiz text
);
-- Bestehende Installationen auf nullable/ohne Default migrieren (idempotent)
ALTER TABLE public.tagesplanung_freigaben ALTER COLUMN freigegeben_am DROP NOT NULL;
ALTER TABLE public.tagesplanung_freigaben ALTER COLUMN freigegeben_am DROP DEFAULT;
ALTER TABLE public.tagesplanung_freigaben ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tpf_sel ON public.tagesplanung_freigaben;
CREATE POLICY tpf_sel ON public.tagesplanung_freigaben FOR SELECT USING (true);
DROP POLICY IF EXISTS tpf_write ON public.tagesplanung_freigaben;
CREATE POLICY tpf_write ON public.tagesplanung_freigaben FOR ALL
  USING (public.is_admin_role(auth.uid()))
  WITH CHECK (public.is_admin_role(auth.uid()));

-- 2) Storage-Bucket für WhatsApp-Sharing (PDF-Upload + signed URL)
INSERT INTO storage.buckets (id, name, public)
VALUES ('share-temp', 'share-temp', false)
ON CONFLICT (id) DO NOTHING;
DROP POLICY IF EXISTS share_temp_select ON storage.objects;
CREATE POLICY share_temp_select ON storage.objects FOR SELECT
  USING (bucket_id = 'share-temp');
DROP POLICY IF EXISTS share_temp_insert ON storage.objects;
CREATE POLICY share_temp_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'share-temp');
DROP POLICY IF EXISTS share_temp_delete ON storage.objects;
CREATE POLICY share_temp_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'share-temp');

-- 3) PostgREST-Schema-Cache neu laden (wichtig!)
NOTIFY pgrst, 'reload schema';
`;

function SetupSqlDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);

  async function copySql() {
    try {
      await navigator.clipboard.writeText(SETUP_SQL);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      toast({ title: "SQL kopiert" });
    } catch {
      toast({
        variant: "destructive",
        title: "Kopieren fehlgeschlagen",
        description: "Bitte SQL manuell markieren und kopieren.",
      });
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Einmaliges DB-Setup</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 text-sm">
          <div className="text-muted-foreground">
            Für „Plan freigeben" und das WhatsApp-Sharing braucht die Cloud-DB
            eine Tabelle + einen Storage-Bucket. Das ist eine{" "}
            <b>einmalige Einrichtung</b> — danach funktioniert beides dauerhaft.
          </div>
          <ol className="list-decimal pl-5 space-y-2">
            <li>
              <a
                href="https://supabase.com/dashboard"
                target="_blank"
                rel="noreferrer"
                className="underline text-primary"
              >
                Supabase-Dashboard öffnen
              </a>{" "}
              → dein Projekt → links im Menü <b>„SQL Editor"</b>.
            </li>
            <li>
              <b>„New query"</b> klicken, das SQL unten einfügen, dann <b>„Run"</b>.
            </li>
            <li>
              Hier zurück → diese Meldung schließen. Fertig.
            </li>
          </ol>
          <div className="relative">
            <pre className="bg-muted rounded-md p-3 text-xs overflow-x-auto whitespace-pre max-h-64">
              {SETUP_SQL}
            </pre>
            <Button
              size="sm"
              variant="outline"
              className="absolute top-2 right-2"
              onClick={copySql}
            >
              <Copy className="h-3.5 w-3.5 mr-1" />
              {copied ? "Kopiert!" : "SQL kopieren"}
            </Button>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Schließen
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── WhatsApp-Share-Auswahl-Dialog (Desktop) ─────────────────────────

function WhatsAppShareDialog({
  payload,
  onClose,
  onDirekt,
  onLink,
}: {
  payload: TeilenInput | null;
  onClose: () => void;
  onDirekt: () => void;
  onLink: () => void;
}) {
  return (
    <Dialog open={!!payload} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Wie willst du den Tagesplan teilen?</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 pt-2">
          <button
            type="button"
            onClick={onDirekt}
            className="w-full text-left rounded-lg border-2 border-emerald-300 bg-emerald-50 hover:bg-emerald-100 p-4 transition"
          >
            <div className="flex items-center gap-2 font-semibold text-emerald-900">
              <Download className="h-5 w-5" />
              PDF direkt im Chat (Drag &amp; Drop)
            </div>
            <div className="text-sm text-emerald-800 mt-1.5">
              Die PDF wird heruntergeladen und WhatsApp Web öffnet sich. Zieh die
              PDF dann aus dem Downloads-Ordner in den Chat — der Empfänger
              sieht die echte PDF mit Vorschau.
            </div>
          </button>
          <button
            type="button"
            onClick={onLink}
            className="w-full text-left rounded-lg border-2 border-sky-300 bg-sky-50 hover:bg-sky-100 p-4 transition"
          >
            <div className="flex items-center gap-2 font-semibold text-sky-900">
              <Share2 className="h-5 w-5" />
              Als klickbaren Link teilen
            </div>
            <div className="text-sm text-sky-800 mt-1.5">
              PDF wird hochgeladen, der Empfänger bekommt einen klickbaren Link
              im WhatsApp-Text (öffnet das Bild im Browser). Funktioniert ohne
              Drag &amp; Drop, ideal wenn der Empfänger nicht am PC ist.
            </div>
          </button>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Abbrechen
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Style-Helper für Tabellen-Zellen ──────────────────────────────────

function th(): React.CSSProperties {
  return {
    border: "1px solid black",
    padding: "6px 8px",
    fontWeight: "bold",
    textAlign: "left",
    background: "white",
  };
}
function td(): React.CSSProperties {
  return {
    border: "1px solid black",
    padding: "8px 10px",
    verticalAlign: "top",
  };
}

// ─── Eine Tabellen-Zeile (eine Einteilung) ────────────────────────────

function EinteilungsZeile({
  e,
  allFahrzeuge,
  alleMa,
  taetigkeitenStamm,
  abwesendIds,
  abwesendGrund,
  eingeteilteIds,
  onTaetigkeit,
  onFahrzeuge,
  onAddMa,
  onRemoveMa,
  onDelete,
}: {
  e: EinteilungMitDetails;
  allFahrzeuge: Fahrzeug[];
  alleMa: Profile[];
  taetigkeitenStamm: Database["public"]["Tables"]["taetigkeiten_stamm"]["Row"][];
  abwesendIds: Set<string>;
  abwesendGrund?: Map<string, string>;
  eingeteilteIds: Set<string>;
  onTaetigkeit: (id: string, val: string) => Promise<void>;
  onFahrzeuge: (id: string, ids: string[]) => Promise<void>;
  onAddMa: (id: string, ids: string[]) => Promise<void>;
  onRemoveMa: (emId: string, einteilungId: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `zeile-${e.einteilung.id}`,
    data: { type: "zeile", einteilungId: e.einteilung.id },
  });
  const [taetEdit, setTaetEdit] = useState(false);
  const [taetVal, setTaetVal] = useState(e.einteilung.taetigkeit ?? "");

  useEffect(() => {
    setTaetVal(e.einteilung.taetigkeit ?? "");
  }, [e.einteilung.taetigkeit]);

  const b = e.baustelle;
  const fzIds = e.fahrzeuge.map((f) => f.id);

  return (
    <tr ref={setDropRef as any} style={isOver ? { background: "rgba(182, 86, 103, 0.08)" } : undefined}>
      {/* BVH */}
      <td style={td()}>
        {b ? (
          <>
            <div
              style={{
                fontWeight: "bold",
                textDecoration: "underline",
                fontSize: "0.95em",
              }}
            >
              {b.bvh_name}
            </div>
            {b.kostenstelle && (
              <div style={{ fontSize: "0.78em", fontStyle: "italic", marginTop: 2 }}>
                {b.kostenstelle}
              </div>
            )}
          </>
        ) : (
          <span className="text-muted-foreground" style={{ fontStyle: "italic" }}>
            (intern)
          </span>
        )}
        <button
          type="button"
          onClick={() => onDelete(e.einteilung.id)}
          className="print:hidden mt-2 text-[10px] text-red-700 hover:underline opacity-60 hover:opacity-100"
          title="Einteilung löschen"
        >
          <Trash2 className="h-3 w-3 inline" /> entfernen
        </button>
      </td>

      {/* Fahrz. */}
      <td style={td()}>
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="w-full text-left hover:bg-amber-50 transition-colors print:hover:bg-transparent"
              style={{ fontWeight: "bold", fontSize: "0.95em" }}
            >
              {e.fahrzeuge.length > 0
                ? e.fahrzeuge.map((f) => (
                    <div key={f.id}>{f.kennzeichen}</div>
                  ))
                : (
                  <span
                    className="text-muted-foreground print:hidden"
                    style={{ fontStyle: "italic", fontWeight: "normal" }}
                  >
                    – wählen –
                  </span>
                )}
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-72 max-h-80 overflow-y-auto" align="start">
            <FahrzeugPicker
              all={allFahrzeuge}
              selected={fzIds}
              onChange={(ids) => onFahrzeuge(e.einteilung.id, ids)}
            />
          </PopoverContent>
        </Popover>
      </td>

      {/* Tätigkeit */}
      <td style={td()}>
        {/* Dropdown zur Schnellauswahl aus den Standard-Tätigkeiten —
            wird im Druck ausgeblendet. */}
        <select
          value=""
          onChange={(ev) => {
            if (ev.target.value) onTaetigkeit(e.einteilung.id, ev.target.value);
            ev.target.value = "";
          }}
          className="print:hidden mb-1 w-full h-7 rounded-md border bg-background px-1.5 text-xs"
          aria-label="Tätigkeit wählen"
        >
          <option value="">– Tätigkeit wählen –</option>
          {taetigkeitenStamm.map((t) => (
            <option key={t.id} value={t.bezeichnung}>
              {t.bezeichnung}
            </option>
          ))}
        </select>
        {taetEdit ? (
          <Textarea
            autoFocus
            value={taetVal}
            onChange={(ev) => setTaetVal(ev.target.value)}
            onBlur={async () => {
              if (taetVal !== (e.einteilung.taetigkeit ?? "")) {
                await onTaetigkeit(e.einteilung.id, taetVal);
              }
              setTaetEdit(false);
            }}
            rows={3}
            className="text-sm font-serif italic"
            style={{ fontFamily: '"Times New Roman", serif' }}
          />
        ) : (
          <div
            onClick={() => setTaetEdit(true)}
            className="cursor-text hover:bg-amber-50 transition-colors print:hover:bg-transparent min-h-[1.5em] whitespace-pre-line"
            style={{ fontStyle: "italic", fontSize: "0.92em" }}
          >
            {e.einteilung.taetigkeit || (
              <span className="text-muted-foreground print:hidden">– klicken oder oben wählen –</span>
            )}
          </div>
        )}
      </td>

      {/* Mitarbeiter */}
      <td style={td()}>
        <div className="space-y-0.5">
          {e.mitarbeiter.map((m) =>
            m.profil ? (
              <DraggableMa
                key={m.ma.id}
                emId={m.ma.id}
                einteilungId={e.einteilung.id}
                name={`${m.profil.nachname} ${m.profil.vorname}`}
                gelesen={!!m.ma.gelesen_am}
                leiter={m.istLeiter}
                onRemove={() => onRemoveMa(m.ma.id, e.einteilung.id)}
              />
            ) : null,
          )}
          <div className="print:hidden">
            <MaPicker
              alleMa={alleMa}
              abwesendIds={abwesendIds}
              abwesendGrund={abwesendGrund}
              eingeteilteIds={eingeteilteIds}
              onAdd={(ids) => onAddMa(e.einteilung.id, ids)}
              trigger={
                <button
                  type="button"
                  className="text-xs text-primary hover:underline mt-1 flex items-center gap-1"
                >
                  <Plus className="h-3 w-3" /> Mitarbeiter
                </button>
              }
            />
          </div>
        </div>
      </td>
    </tr>
  );
}

// ─── Mitarbeiter-zentrierte Sicht ─────────────────────────────────────

function MitarbeiterSicht({
  plan,
  alleBaustellen,
  partienById,
  onAssign,
  onRemove,
}: {
  plan: ReturnType<typeof useTagesplanung>["data"] extends infer T ? T | null : null;
  alleBaustellen: Baustelle[];
  partienById: Record<string, Database["public"]["Tables"]["partien"]["Row"]>;
  onAssign: (maId: string, baustelleId: string) => Promise<void>;
  onRemove: (maId: string) => Promise<void>;
}) {
  if (!plan) return null;

  // Eingeteilte MA: maId -> { ma, einteilung, baustelle }
  type MaZeile = {
    ma: Profile;
    einteilungId: string | null;
    baustelle: Baustelle | null;
    partie: PartieRow | null;
  };
  const eingeteilt: MaZeile[] = [];
  const eingeteiltIds = new Set<string>();
  for (const e of plan.einteilungen) {
    for (const m of e.mitarbeiter) {
      if (m.profil && !eingeteiltIds.has(m.profil.id)) {
        eingeteiltIds.add(m.profil.id);
        eingeteilt.push({
          ma: m.profil,
          einteilungId: e.einteilung.id,
          baustelle: e.baustelle,
          partie: e.partie,
        });
      }
    }
  }

  const abwesendIds = new Set(plan.abwesende.map((a) => a.ma.id));
  const nichtEingeteilt: MaZeile[] = plan.alleMa
    .filter((m) => !eingeteiltIds.has(m.id) && !abwesendIds.has(m.id))
    .map((m) => ({ ma: m, einteilungId: null, baustelle: null, partie: null }));

  // Eingeteilte nach Baustelle gruppieren — NUR belegte Baustellen
  // (Wunsch: Baustellen ohne Mitarbeiter erscheinen im Tagesplan nicht).
  const groupedByBaustelle = new Map<
    string,
    { baustelle: Baustelle | null; rows: MaZeile[]; partie: PartieRow | null }
  >();
  for (const z of eingeteilt) {
    const key = z.baustelle?.id ?? "ohne-baustelle";
    if (!groupedByBaustelle.has(key))
      groupedByBaustelle.set(key, { baustelle: z.baustelle, rows: [], partie: null });
    const g = groupedByBaustelle.get(key)!;
    g.rows.push(z);
    // Arbeiten zwei Partien auf einer Baustelle, bestimmt die in der
    // Polierplanung vordere den Platz der Gruppe.
    if (g.partie === null || vergleichePartien(z.partie, g.partie) < 0) g.partie = z.partie;
  }
  // Reihenfolge wie die Polierplanung — vorher rein alphabetisch nach BVH.
  const groupList = Array.from(groupedByBaustelle.values()).sort((a, b) => {
    const p = vergleichePartien(a.partie, b.partie);
    if (p !== 0) return p;
    return (a.baustelle?.bvh_name ?? "zzz").localeCompare(b.baustelle?.bvh_name ?? "zzz");
  });

  // Heutige Baustellen (für den Picker — Quick-Aktionen)
  const heutigeBaustellen = plan.einteilungen
    .map((e) => e.baustelle)
    .filter((b): b is Baustelle => !!b);
  const heutigeBaustellenWithCounts = heutigeBaustellen.map((b) => ({
    baustelle: b,
    anzahl: plan.einteilungen.find((e) => e.baustelle?.id === b.id)?.mitarbeiter.length ?? 0,
  }));

  const partieDot = (maId: string) => {
    const ma = plan.alleMa.find((p) => p.id === maId);
    const partie = ma?.partie_id ? partienById[ma.partie_id] : null;
    return (
      <span
        className="inline-block h-2.5 w-2.5 rounded-full shrink-0"
        style={{ background: partie?.farbcode ?? "#cbd5e1" }}
        title={partie?.name ?? "ohne Partie"}
      />
    );
  };

  return (
    <div className="space-y-4">
      {/* Stats */}
      <Card>
        <CardContent className="p-3 flex flex-wrap items-center gap-3 text-sm">
          <div className="flex items-center gap-1.5">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            <span className="font-bold tabular-nums">{eingeteilt.length}</span>
            <span className="text-muted-foreground">eingeteilt</span>
          </div>
          <span className="text-muted-foreground">·</span>
          <div className="flex items-center gap-1.5">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            <span className="font-bold tabular-nums">{nichtEingeteilt.length}</span>
            <span className="text-muted-foreground">nicht eingeteilt</span>
          </div>
          <span className="text-muted-foreground">·</span>
          <div className="flex items-center gap-1.5">
            <HeartPulse className="h-4 w-4 text-red-500" />
            <span className="font-bold tabular-nums">{plan.abwesende.length}</span>
            <span className="text-muted-foreground">abwesend</span>
          </div>
        </CardContent>
      </Card>

      {/* Nicht eingeteilt */}
      {nichtEingeteilt.length > 0 && (
        <Card className="border-amber-300">
          <CardContent className="p-3 space-y-2">
            <div className="flex items-center gap-1.5 text-sm font-semibold text-amber-900">
              <AlertTriangle className="h-4 w-4" />
              Nicht eingeteilt heute ({nichtEingeteilt.length})
            </div>
            <div className="divide-y divide-amber-100">
              {nichtEingeteilt.map((z) => (
                <div key={z.ma.id} className="flex items-center gap-2 py-1.5">
                  {partieDot(z.ma.id)}
                  <span className="font-medium text-sm flex-1 min-w-0 truncate">
                    {z.ma.nachname} {z.ma.vorname}
                  </span>
                  <BaustellenPickerPopover
                    label="→ Baustelle wählen"
                    alleBaustellen={alleBaustellen}
                    heutigeBaustellen={heutigeBaustellenWithCounts}
                    onPick={(bsId) => onAssign(z.ma.id, bsId)}
                    onRemove={null}
                  />
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Eingeteilt (nach Baustelle gruppiert) */}
      {eingeteilt.length > 0 && (
        <Card>
          <CardContent className="p-3 space-y-3">
            <div className="text-sm font-semibold">
              Eingeteilt ({eingeteilt.length})
            </div>
            <div className="space-y-3">
              {groupList.map((g) => (
                <div key={g.baustelle?.id ?? "x"}>
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground border-b pb-1 mb-1">
                    <Building2 className="h-3.5 w-3.5" />
                    {g.baustelle?.bvh_name ?? "Ohne Baustelle"}
                    {g.baustelle?.kostenstelle && (
                      <span className="font-normal italic">
                        · {g.baustelle.kostenstelle}
                      </span>
                    )}
                    <span className="font-normal ml-auto">
                      {g.rows.length} MA
                    </span>
                  </div>
                  <div className="divide-y divide-border/60">
                    {g.rows.map((z) => (
                      <div key={z.ma.id} className="flex items-center gap-2 py-1.5">
                        {partieDot(z.ma.id)}
                        <span className="text-sm flex-1 min-w-0 truncate">
                          {z.ma.nachname} {z.ma.vorname}
                        </span>
                        <BaustellenPickerPopover
                          label="ändern"
                          alleBaustellen={alleBaustellen}
                          heutigeBaustellen={heutigeBaustellenWithCounts.filter(
                            (h) => h.baustelle.id !== g.baustelle?.id,
                          )}
                          onPick={(bsId) => onAssign(z.ma.id, bsId)}
                          onRemove={() => onRemove(z.ma.id)}
                          compact
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Abwesend */}
      {plan.abwesende.length > 0 && (
        <Card>
          <CardContent className="p-3 space-y-2">
            <div className="text-sm font-semibold">
              Abwesend ({plan.abwesende.length})
            </div>
            <div className="divide-y">
              {plan.abwesende.map((a) => (
                <div key={a.ma.id} className="flex items-center gap-2 py-1.5 text-sm">
                  {partieDot(a.ma.id)}
                  <span className="flex-1 min-w-0 truncate">
                    {a.ma.nachname} {a.ma.vorname}
                  </span>
                  <span className="text-xs italic text-muted-foreground inline-flex items-center gap-1">
                    {a.status === "urlaub" && <Sun className="h-3.5 w-3.5" />}
                    {a.status === "krank" && <HeartPulse className="h-3.5 w-3.5" />}
                    {a.status === "schlechtwetter" && <CloudRain className="h-3.5 w-3.5" />}
                    {a.status === "berufsschule" && <GraduationCap className="h-3.5 w-3.5" />}
                    {a.status === "polierschule" && <BookOpen className="h-3.5 w-3.5" />}
                    {a.status === "bundesheer" && <Shield className="h-3.5 w-3.5" />}
                    {a.status === "urlaub" && "Urlaub"}
                    {a.status === "krank" && "Krank"}
                    {a.status === "schlechtwetter" && "Schlechtwetter"}
                    {a.status === "berufsschule" && "Berufsschule"}
                    {a.status === "polierschule" && "Polierschule"}
                    {a.status === "bundesheer" && "Bundesheer"}
                    {a.bis && ` bis ${new Date(a.bis).toLocaleDateString("de-AT", { day: "2-digit", month: "2-digit" })}`}
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ─── Baustellen-Picker Popover für MA-Sicht ───────────────────────────

function BaustellenPickerPopover({
  label,
  alleBaustellen,
  heutigeBaustellen,
  onPick,
  onRemove,
  compact = false,
}: {
  label: string;
  alleBaustellen: Baustelle[];
  heutigeBaustellen: { baustelle: Baustelle; anzahl: number }[];
  onPick: (baustelleId: string) => Promise<void> | void;
  onRemove: (() => Promise<void> | void) | null;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);

  const handlePick = async (bsId: string) => {
    await onPick(bsId);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant={compact ? "ghost" : "outline"}
          className={compact ? "h-7 text-xs" : "h-8 text-xs"}
        >
          {label}
          <ArrowRight className="h-3 w-3 ml-1" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-2" align="end">
        <div className="space-y-2">
          {heutigeBaustellen.length > 0 && (
            <div className="space-y-0.5">
              <div className="text-[10px] uppercase text-muted-foreground px-1">
                Heutige Einteilungen
              </div>
              {heutigeBaustellen.map((h) => (
                <button
                  key={h.baustelle.id}
                  type="button"
                  onClick={() => handlePick(h.baustelle.id)}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-muted text-sm text-left"
                >
                  <Plus className="h-3.5 w-3.5 text-primary shrink-0" />
                  <span className="flex-1 truncate">{h.baustelle.bvh_name}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {h.anzahl} MA
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className="space-y-0.5">
            <div className="text-[10px] uppercase text-muted-foreground px-1">
              Alle Baustellen
            </div>
            <div className="max-h-48 overflow-y-auto">
              {alleBaustellen
                .filter((b) => !heutigeBaustellen.some((h) => h.baustelle.id === b.id))
                .map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => handlePick(b.id)}
                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-muted text-sm text-left"
                  >
                    <Building2 className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span className="flex-1 truncate">{b.bvh_name}</span>
                    {b.kostenstelle && (
                      <span className="text-[10px] italic text-muted-foreground">
                        {b.kostenstelle}
                      </span>
                    )}
                  </button>
                ))}
            </div>
          </div>
          {onRemove && (
            <div className="border-t pt-2">
              <button
                type="button"
                onClick={async () => {
                  await onRemove();
                  setOpen(false);
                }}
                className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-red-50 text-sm text-left text-red-700"
              >
                <X className="h-3.5 w-3.5 shrink-0" />
                Aus Einteilung entfernen
              </button>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ─── Draggable MA-Karte ───────────────────────────────────────────────

function DraggableMa({
  emId,
  einteilungId,
  name,
  gelesen,
  leiter,
  onRemove,
}: {
  emId: string;
  einteilungId: string;
  name: string;
  gelesen: boolean;
  /** Polier/Partieleiter — fett und ganz oben. */
  leiter?: boolean;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `ma-${emId}`,
    data: { type: "ma", emId, einteilungId, name },
  });

  return (
    <div
      ref={setNodeRef}
      className="flex items-center justify-between group"
      style={{
        fontSize: "0.95em",
        opacity: isDragging ? 0.3 : 1,
        cursor: "grab",
        touchAction: "none",
      }}
      {...attributes}
      {...listeners}
    >
      <span style={{ fontWeight: leiter ? 700 : 500 }} title={leiter ? "Polier/Partieleiter" : undefined}>
        {name}
        {gelesen && (
          <span
            className="ml-1.5 inline-flex items-center text-emerald-700"
            title="Plan vom Mitarbeiter zur Kenntnis genommen"
          >
            <CheckCircle2 className="h-3 w-3" />
          </span>
        )}
      </span>
      <button
        type="button"
        onClick={(ev) => {
          ev.stopPropagation();
          onRemove();
        }}
        onPointerDown={(ev) => ev.stopPropagation()}
        className="print:hidden opacity-0 group-hover:opacity-100 text-red-700 hover:bg-red-50 rounded p-0.5 transition"
        title="Entfernen"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}

// ─── Fahrzeug-Multi-Picker ────────────────────────────────────────────

function FahrzeugPicker({
  all,
  selected,
  onChange,
}: {
  all: Fahrzeug[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const [sel, setSel] = useState<Set<string>>(new Set(selected));
  useEffect(() => setSel(new Set(selected)), [selected.join(",")]); // eslint-disable-line

  // Jeder Toggle speichert sofort — wie der MA-Picker. Kein „Übernehmen" nötig.
  const toggle = (id: string) => {
    const next = new Set(sel);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSel(next);
    onChange(Array.from(next));
  };

  const byKat = useMemo(() => {
    const out = new Map<string, Fahrzeug[]>();
    for (const f of all) {
      const k = f.kategorie ?? "sonstige";
      if (!out.has(k)) out.set(k, []);
      out.get(k)!.push(f);
    }
    return Array.from(out.entries());
  }, [all]);

  return (
    <div className="space-y-2">
      <div className="text-xs font-semibold uppercase text-muted-foreground">
        Fahrzeuge auswählen
      </div>
      {byKat.map(([kat, list]) => (
        <div key={kat}>
          <div className="text-[10px] text-muted-foreground mb-0.5">{kat}</div>
          <div className="space-y-0.5">
            {list.map((f) => (
              <label
                key={f.id}
                className="flex items-center gap-2 text-sm cursor-pointer hover:bg-muted/50 rounded px-1 py-0.5"
              >
                <input
                  type="checkbox"
                  checked={sel.has(f.id)}
                  onChange={() => toggle(f.id)}
                />
                <span className="font-medium">{f.kennzeichen}</span>
                {f.bezeichnung && (
                  <span className="text-xs text-muted-foreground truncate">
                    {f.bezeichnung}
                  </span>
                )}
              </label>
            ))}
          </div>
        </div>
      ))}
      <div className="text-[10px] text-muted-foreground text-center pt-1">
        Auswahl wird automatisch gespeichert
      </div>
    </div>
  );
}

// ─── MA-Picker als Dialog ──────────────────────────────────────────────

function MaPicker({
  alleMa,
  abwesendIds,
  abwesendGrund,
  eingeteilteIds,
  onAdd,
  trigger,
}: {
  alleMa: Profile[];
  abwesendIds: Set<string>;
  abwesendGrund?: Map<string, string>;
  eingeteilteIds: Set<string>;
  onAdd: (ids: string[]) => void;
  trigger: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");

  const passtZurSuche = (m: Profile, s: string) =>
    !s ||
    `${m.vorname} ${m.nachname}`.toLowerCase().includes(s) ||
    `${m.nachname} ${m.vorname}`.toLowerCase().includes(s);

  const visible = useMemo(() => {
    const s = search.trim().toLowerCase();
    return alleMa
      .filter((m) => !abwesendIds.has(m.id) && !eingeteilteIds.has(m.id))
      .filter((m) => passtZurSuche(m, s));
  }, [alleMa, abwesendIds, eingeteilteIds, search]);

  /** Abwesend gemeldete MA — früher komplett ausgeblendet, dadurch war
   *  „kommt einen Tag früher zurück" gar nicht abbildbar. Jetzt separat
   *  wählbar; beim Hinzufügen wird die Abwesenheit für den Tag entfernt. */
  const abwesendeSichtbar = useMemo(() => {
    const s = search.trim().toLowerCase();
    return alleMa
      .filter((m) => abwesendIds.has(m.id) && !eingeteilteIds.has(m.id))
      .filter((m) => passtZurSuche(m, s));
  }, [alleMa, abwesendIds, eingeteilteIds, search]);

  const apply = () => {
    if (sel.size === 0) {
      setOpen(false);
      return;
    }
    onAdd(Array.from(sel));
    setSel(new Set());
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Mitarbeiter hinzufügen</DialogTitle>
        </DialogHeader>
        <Input
          autoFocus
          placeholder="Suchen…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-10"
        />
        <div className="max-h-72 overflow-y-auto space-y-0.5">
          {visible.map((m) => (
            <label
              key={m.id}
              className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-muted/50 cursor-pointer text-sm"
            >
              <input
                type="checkbox"
                checked={sel.has(m.id)}
                onChange={() => {
                  const next = new Set(sel);
                  if (next.has(m.id)) next.delete(m.id);
                  else next.add(m.id);
                  setSel(next);
                }}
              />
              <span className="font-medium">
                {m.nachname} {m.vorname}
              </span>
            </label>
          ))}
          {visible.length === 0 && abwesendeSichtbar.length === 0 && (
            <div className="text-center py-4 text-sm text-muted-foreground">
              Keine freien Mitarbeiter
            </div>
          )}

          {abwesendeSichtbar.length > 0 && (
            <>
              <div className="text-[10px] uppercase tracking-wide text-muted-foreground px-2 pt-3 pb-1 border-t mt-2">
                Abwesend gemeldet — nur wählen, wenn doch da
              </div>
              {abwesendeSichtbar.map((m) => {
                const grund = abwesendGrund?.get(m.id);
                return (
                  <label
                    key={m.id}
                    className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-muted/50 cursor-pointer text-sm"
                  >
                    <input
                      type="checkbox"
                      checked={sel.has(m.id)}
                      onChange={() => {
                        const next = new Set(sel);
                        if (next.has(m.id)) next.delete(m.id);
                        else next.add(m.id);
                        setSel(next);
                      }}
                    />
                    <span className="font-medium text-muted-foreground">
                      {m.nachname} {m.vorname}
                    </span>
                    <span className="text-[9px] ml-auto shrink-0 rounded-full border px-1.5 py-0.5 text-muted-foreground">
                      {grund ?? "abwesend"}
                    </span>
                  </label>
                );
              })}
              <div className="text-[10px] text-muted-foreground px-2 pb-1">
                Beim Hinzufügen wird die Abwesenheit für diesen Tag entfernt.
              </div>
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Abbrechen
          </Button>
          <Button onClick={apply} disabled={sel.size === 0}>
            {sel.size > 0 ? `${sel.size} hinzufügen` : "Hinzufügen"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Dialog „Einteilung hinzufügen" ──────────────────────────────────

function AddEinteilungDialog({
  baustellen,
  fahrzeuge,
  alleMa,
  abwesendIds,
  abwesendGrund,
  eingeteilteIds,
  onAdd,
}: {
  baustellen: Baustelle[];
  fahrzeuge: Fahrzeug[];
  alleMa: Profile[];
  abwesendIds: Set<string>;
  abwesendGrund?: Map<string, string>;
  eingeteilteIds: Set<string>;
  onAdd: (input: {
    baustelle_id: string;
    taetigkeit: string;
    mitarbeiterIds: string[];
    fahrzeugIds: string[];
  }) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [bsId, setBsId] = useState<string>("");
  const [taet, setTaet] = useState("");
  const [maIds, setMaIds] = useState<Set<string>>(new Set());
  const [fzIds, setFzIds] = useState<Set<string>>(new Set());

  const reset = () => {
    setBsId("");
    setTaet("");
    setMaIds(new Set());
    setFzIds(new Set());
  };

  const submit = async () => {
    if (!bsId) return;
    await onAdd({
      baustelle_id: bsId,
      taetigkeit: taet,
      mitarbeiterIds: Array.from(maIds),
      fahrzeugIds: Array.from(fzIds),
    });
    reset();
    setOpen(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        setOpen(o);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <Plus className="h-4 w-4 mr-1.5" /> Einteilung hinzufügen
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Neue Einteilung</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label className="text-sm">Baustelle</Label>
            <BaustelleCombobox
              baustellen={baustellen}
              value={bsId}
              onChange={(v) => setBsId(v ?? "")}
              allowClear
            />
          </div>
          <div>
            <Label className="text-sm">Tätigkeit</Label>
            <Textarea
              value={taet}
              onChange={(e) => setTaet(e.target.value)}
              rows={2}
              placeholder="z.B. Montage, Produktion, Service…"
            />
          </div>
          <div>
            <Label className="text-sm">Fahrzeuge</Label>
            <div className="max-h-32 overflow-y-auto border rounded p-2 text-sm">
              {fahrzeuge.map((f) => (
                <label
                  key={f.id}
                  className="flex items-center gap-2 hover:bg-muted/50 rounded px-1 py-0.5 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={fzIds.has(f.id)}
                    onChange={() => {
                      const next = new Set(fzIds);
                      if (next.has(f.id)) next.delete(f.id);
                      else next.add(f.id);
                      setFzIds(next);
                    }}
                  />
                  <span className="font-medium">{f.kennzeichen}</span>
                  {f.bezeichnung && (
                    <span className="text-xs text-muted-foreground">
                      {f.bezeichnung}
                    </span>
                  )}
                </label>
              ))}
            </div>
          </div>
          <div>
            <Label className="text-sm">Mitarbeiter</Label>
            <div className="max-h-44 overflow-y-auto border rounded p-2 text-sm space-y-0.5">
              {/* Abwesende stehen unten mit Grund — sonst wäre „kommt früher
                  zurück" auch über eine neue Einteilung nicht abbildbar. */}
              {[...alleMa]
                .filter((m) => !eingeteilteIds.has(m.id))
                .sort(
                  (a, b) =>
                    Number(abwesendIds.has(a.id)) - Number(abwesendIds.has(b.id)),
                )
                .map((m) => {
                  const abwesend = abwesendIds.has(m.id);
                  return (
                    <label
                      key={m.id}
                      className="flex items-center gap-2 hover:bg-muted/50 rounded px-1 py-0.5 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={maIds.has(m.id)}
                        onChange={() => {
                          const next = new Set(maIds);
                          if (next.has(m.id)) next.delete(m.id);
                          else next.add(m.id);
                          setMaIds(next);
                        }}
                      />
                      <span className={abwesend ? "text-muted-foreground" : undefined}>
                        {m.nachname} {m.vorname}
                      </span>
                      {abwesend && (
                        <span className="text-[9px] ml-auto shrink-0 rounded-full border px-1.5 py-0.5 text-muted-foreground">
                          {abwesendGrund?.get(m.id) ?? "abwesend"}
                        </span>
                      )}
                    </label>
                  );
                })}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Abbrechen
          </Button>
          <Button onClick={submit} disabled={!bsId}>
            Einteilung anlegen
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Sonderfälle-Block ────────────────────────────────────────────────

function SonderfaelleBlock({
  abwesende,
  notiz,
  onNotizChange,
}: {
  abwesende: { ma: Profile; status: string; seit?: string; bis?: string }[];
  notiz: string;
  onNotizChange: (val: string) => void;
}) {
  const urlaub = abwesende.filter((a) => a.status === "urlaub");
  const krank = abwesende.filter((a) => a.status === "krank");
  const sw = abwesende.filter((a) => a.status === "schlechtwetter");
  const schule = abwesende.filter((a) => a.status === "berufsschule");
  const polierschule = abwesende.filter((a) => a.status === "polierschule");
  const bundesheer = abwesende.filter((a) => a.status === "bundesheer");

  const [notizVal, setNotizVal] = useState(notiz);
  const [notizTimer, setNotizTimer] = useState<any>(null);

  useEffect(() => {
    setNotizVal(notiz);
  }, [notiz]);

  const handleChange = (v: string) => {
    setNotizVal(v);
    if (notizTimer) clearTimeout(notizTimer);
    setNotizTimer(setTimeout(() => onNotizChange(v), 600));
  };

  const renderListe = (
    list: typeof abwesende,
  ): React.ReactNode => {
    if (list.length === 0) return <span style={{ fontStyle: "italic" }}>—</span>;
    return list
      .map((a) => {
        const name = `${a.ma.nachname} ${a.ma.vorname}`;
        // Enddatum ist die wichtigste Angabe — bis wann fehlt der Mann.
        const suffix = a.seit && a.bis
          ? ` (${formatRange(a.seit, a.bis)})`
          : a.bis
          ? ` (bis ${shortDate(a.bis)})`
          : a.seit
          ? ` (seit ${shortDate(a.seit)})`
          : "";
        return `${name}${suffix}`;
      })
      .join(" · ");
  };

  return (
    <div
      style={{
        border: "1px solid black",
        padding: "10px 12px",
        fontSize: "0.92em",
      }}
    >
      <div
        style={{
          fontWeight: "bold",
          textDecoration: "underline",
          marginBottom: 8,
          fontStyle: "italic",
        }}
      >
        Sonderfälle:
      </div>
      <div className="space-y-1.5">
        <div className="flex gap-2">
          <span style={{ fontWeight: "bold", minWidth: 110 }}>Urlaub / ZA:</span>
          <span>{renderListe(urlaub)}</span>
        </div>
        <div className="flex gap-2">
          <span style={{ fontWeight: "bold", minWidth: 110 }}>Krank:</span>
          <span>{renderListe(krank)}</span>
        </div>
        <div className="flex gap-2">
          <span style={{ fontWeight: "bold", minWidth: 110 }}>Schlechtwetter:</span>
          <span>{renderListe(sw)}</span>
        </div>
        <div className="flex gap-2">
          <span style={{ fontWeight: "bold", minWidth: 110 }}>Berufsschule:</span>
          <span>{renderListe(schule)}</span>
        </div>
        {polierschule.length > 0 && (
          <div className="flex gap-2">
            <span style={{ fontWeight: "bold", minWidth: 110 }}>Polierschule:</span>
            <span>{renderListe(polierschule)}</span>
          </div>
        )}
        {bundesheer.length > 0 && (
          <div className="flex gap-2">
            <span style={{ fontWeight: "bold", minWidth: 110 }}>Bundesheer:</span>
            <span>{renderListe(bundesheer)}</span>
          </div>
        )}
        <div className="pt-2 border-t border-black/20 mt-2">
          <div
            style={{ fontWeight: "bold", marginBottom: 4 }}
          >
            Sonstige Hinweise:
          </div>
          <Textarea
            value={notizVal}
            onChange={(e) => handleChange(e.target.value)}
            rows={3}
            placeholder="z.B. Polierschule, Berufsschule, Bundesheer, Stempeln …"
            className="text-sm print:border-0 print:p-0"
            style={{
              fontFamily: '"Times New Roman", serif',
              background: "transparent",
            }}
          />
        </div>
      </div>
    </div>
  );
}

function shortDate(iso: string): string {
  const d = new Date(iso + "T00:00:00");
  return `${d.getDate()}.${d.getMonth() + 1}.`;
}
function formatRange(von: string, bis: string): string {
  return `${shortDate(von)} – ${shortDate(bis)}`;
}
