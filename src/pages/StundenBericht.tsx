/**
 * Baustellenstundenbericht — Durchsicht-/Unterschrift-/Kontroll-Ansicht.
 *
 * Zeigt einen Halbmonats-Bericht eines Mitarbeiters als Raster
 * (Baustellen × Tage), handytauglich. Geänderte Tage (Abweichung vom
 * Snapshot bei Erzeugung) sind gelb. Workflow: offen → unterschrieben →
 * bestaetigt. Einmal unterschrieben (= abgeschickt) kann der Mitarbeiter
 * nichts mehr ändern — die Verwaltung kann den Bericht aber „Zur nochmaligen
 * Unterschrift zurücksetzen“ (J. Maurer, 01.12.2026), dann ist er wieder offen.
 */

import { useEffect, useMemo, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { zurueck } from "@/lib/menuGedaechtnis";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PageHeader } from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import {
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Loader2,
  Download,
  BellRing,
  Check,
  PenLine,
  CheckCircle2,
  AlertTriangle,
  History,
  FileText,
  Mail,
  RotateCcw,
} from "lucide-react";
import type { Database, TagStatus, BuchungStatus, StundenBerichtStatus } from "@/integrations/supabase/types";
import { localIso } from "@/lib/dateFmt";
import { fmtHNum } from "@/lib/zeiterfassung";
import { useStundenTageList, type StundenTagFull } from "@/hooks/useStundenTag";
import {
  useStundenBericht,
  useStundenBerichteList,
  useStundenBerichtAktionen,
  logBerichtAenderung,
  istErledigtOhneUnterschrift,
} from "@/hooks/useStundenBericht";
import { StundenberichtErinnernDialog, useLetzteErinnerung } from "@/components/StundenberichtErinnernDialog";
import { geaenderteTage, type BerichtSnapshot } from "@/lib/stundenBerichtDiff";
import { TagBearbeitenDialog } from "@/components/TagBearbeitenDialog";
import { UnterschriftDialog } from "@/components/UnterschriftDialog";
import { BsbVersendenDialog } from "@/components/BsbVersendenDialog";
import { useZulagenTypen } from "@/hooks/useStammdatenStunden";
import { aggregiereFahrtgeld, aggregiereZulagen, zusatzZeilenJeTag } from "@/lib/stundenAggregation";
import { baueRasterZeilen, buildBerichtPdf, schlechtwetterLabel, tagInfo } from "@/lib/bsbPdfHelper";
import { archiviereBericht } from "@/lib/berichtArchiv";
import { ladeBeilagen } from "@/lib/berichtBeilagen";
import { zipHerunterladen } from "@/lib/zipDownload";
import { UeberstundenWahlCard } from "@/components/stunden/UeberstundenWahlCard";

const STATUS_LABEL: Record<TagStatus, string> = {
  baustelle: "Baustelle",
  firma: "Firma",
  krank: "Krank",
  urlaub: "Urlaub",
  schlechtwetter: "Schlechtwetter",
  feiertag: "Feiertag",
  berufsschule: "Berufsschule",
  polierschule: "Polierschule",
  bundesheer: "Bundesheer",
};
const ABWESEND_KUERZEL: Partial<Record<TagStatus, string>> = {
  urlaub: "U",
  krank: "K",
  schlechtwetter: "SW",
  feiertag: "F",
  berufsschule: "BS",
  polierschule: "PS",
  bundesheer: "BH",
};
const ART_ORDER: Record<TagStatus, number> = {
  baustelle: 0,
  firma: 1,
  berufsschule: 2,
  polierschule: 2,
  bundesheer: 2,
  urlaub: 3,
  krank: 4,
  schlechtwetter: 5,
  feiertag: 6,
};

/** Kurzform für die Auswahl in der Prüf-Leiste. */
const STATUS_KURZ: Record<StundenBerichtStatus, string> = {
  offen: "MA unterschreibt noch",
  unterschrieben: "wartet auf Büro",
  bestaetigt: "bestätigt, nicht versendet",
  versendet: "versendet",
};

/** Welche Berichte die Prüf-Leiste durchgeht (bleibt im Tab gemerkt). */
type ReiheUmfang = "wartend_alle" | "wartend_periode" | "periode";
const REIHE_KEY = "bsb-pruefen-reihe";
const MONAT_KURZ = ["Jän", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
/** Büro-Unterschrift: einmal geleistet, gilt sie für weitere Bestätigungen
 *  in diesem Tab — nicht bei jedem Bericht neu unterschreiben. */
let gemerkteBueroUnterschrift: string | null = null;
const ladeSession = <T,>(key: string, ersatz: T): T => {
  try {
    const v = sessionStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : ersatz;
  } catch {
    return ersatz;
  }
};
const speichereSession = (key: string, wert: unknown) => {
  try {
    sessionStorage.setItem(key, JSON.stringify(wert));
  } catch {
    /* privater Modus — dann eben nur bis zum Neuladen */
  }
};

const STATUS_BADGE: Record<
  StundenBerichtStatus,
  { label: string; cls: string }
> = {
  offen: {
    label: "Bitte durchsehen und unterschreiben",
    cls: "bg-slate-100 text-slate-800 border-slate-300",
  },
  unterschrieben: {
    label: "Wartet auf Büro-Bestätigung",
    cls: "bg-blue-100 text-blue-900 border-blue-300",
  },
  bestaetigt: {
    label: "Bestätigt — bereit zum Versand",
    cls: "bg-emerald-100 text-emerald-900 border-emerald-300",
  },
  versendet: {
    label: "Abgeschlossen — versendet",
    cls: "bg-emerald-600 text-white border-emerald-700",
  },
};


function fmtTag(iso: string): string {
  const d = new Date(iso + "T00:00:00");
  return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.`;
}

/** Lesbarer Zeitstempel "dd.mm.yyyy, HH:MM" aus ISO-Timestamp. */
function fmtTs(ts: string | null | undefined): string {
  if (!ts) return "";
  return new Date(ts).toLocaleString("de-AT", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Synthetischer leerer Tag — für das Erfassen eines bisher leeren Datums. */
function leererTag(mitarbeiterId: string, datum: string): StundenTagFull {
  return {
    tag: {
      id: "",
      mitarbeiter_id: mitarbeiterId,
      datum,
      tag_status: "baustelle",
      netto_stunden: 0,
      vm_pause: false,
      mittag_pause: false,
      arbeitsbeginn: null,
      anmerkung: null,
      status: "erfasst" as BuchungStatus,
      erfasst_von: null,
      bestaetigt_am: null,
      freigegeben_zm_id: null,
      freigegeben_zm_am: null,
      freigegeben_buero_id: null,
      freigegeben_buero_am: null,
      abgelehnt_grund: null,
      created_at: "",
      updated_at: "",
    },
    taetigkeiten: [],
    zulagen: [],
    fahrt: null,
  };
}

export default function StundenBericht() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user, isAdmin } = useAuth();
  const [archivBusy, setArchivBusy] = useState(false);
  const qc = useQueryClient();

  const { data: bericht, isLoading } = useStundenBericht(id);
  /** Anzahl gültiger Archiv-PDFs dieses Berichts (null = noch unbekannt). */
  const { data: archivStand = null } = useQuery({
    queryKey: ["bericht_archiv_stand", id],
    enabled: !!id,
    queryFn: async () => {
      const { count } = await (supabase as any)
        .from("bericht_archiv")
        .select("id", { count: "exact", head: true })
        .eq("art", "stundenbericht")
        .eq("bericht_id", id)
        .is("ueberholt_am", null);
      return (count ?? 0) as number;
    },
  });
  const aktionen = useStundenBerichtAktionen();

  const { data: tage = [] } = useStundenTageList({
    fromDate: bericht?.von_datum ?? "2000-01-01",
    toDate: bericht?.bis_datum ?? "2000-01-01",
    mitarbeiterIds: bericht?.mitarbeiter_id ? [bericht.mitarbeiter_id] : [],
    enabled: !!bericht,
  });

  const { data: baustellen = [] } = useQuery({
    queryKey: ["baustellen_kostenstelle", "mit_kategorie", "mit_adresse"],
    queryFn: async () => {
      const { data } = await supabase
        .from("baustellen")
        .select("id, bvh_name, kostenstelle, kategorie, baustellen_adresse, plz, ort");
      return (
        (data as {
          id: string;
          bvh_name: string;
          kostenstelle: string | null;
          kategorie: string;
          baustellen_adresse: string | null;
          plz: string | null;
          ort: string | null;
        }[]) ?? []
      );
    },
  });
  const baustelleMap = useMemo(
    () => new Map(baustellen.map((b) => [b.id, b])),
    [baustellen],
  );

  const { data: zulagenTypen = [] } = useZulagenTypen();

  const [editTag, setEditTag] = useState<StundenTagFull | null>(null);
  const [signOpen, setSignOpen] = useState(false);
  /** Überstunden-Wahl (Teil II) noch nicht gespeichert — z. B. Auszahlen ohne Stunden. */
  const [wahlUngespeichert, setWahlUngespeichert] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [versendenOpen, setVersendenOpen] = useState(false);
  /** Wenn gesetzt: Büro-User hat im Bestätigen-Dialog unterschrieben und
   *  der Versand-Dialog soll mit dieser Signatur an die RPC. */
  const [bueroSignature, setBueroSignature] = useState<string | null>(null);
  const [bueroSignOpen, setBueroSignOpen] = useState(false);
  /** Mehrere auf einmal versenden (alle bestätigten) — null = nur dieser Bericht. */
  const [versandIds, setVersandIds] = useState<string[] | null>(null);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [erinnernOffen, setErinnernOffen] = useState(false);
  /** Zweck der Büro-Unterschrift: nur bestätigen oder (bestätigen +) senden. */
  const [signZweck, setSignZweck] = useState<"bestaetigen" | "senden">("senden");
  const [bestaetigtBusy, setBestaetigtBusy] = useState(false);
  const [zuruecksetzenBusy, setZuruecksetzenBusy] = useState(false);
  const [erledigtBusy, setErledigtBusy] = useState(false);

  // ─── Prüf-Leiste (Wunsch J. Maurer, 22.10.2026) ──────────────────────
  // Alle Berichte derselben Periode alphabetisch nacheinander prüfen, ohne
  // zurück in die Liste; „Passt" merkt vor, am Ende alle auf einmal mit
  // einer Unterschrift bestätigen und versenden.
  // 23.10.: Die Reihe lief nur innerhalb EINER Periode und blieb am Ende
  // stehen („da hakt es") — jetzt standardmäßig über alle Monate.
  const { data: periodeBerichte = [] } = useStundenBerichteList({
    jahr: bericht?.jahr,
    monat: bericht?.monat,
    teil: bericht?.teil,
    enabled: !!bericht && isAdmin,
  });
  const { data: wartendeAlle = [] } = useStundenBerichteList({
    status: ["unterschrieben", "bestaetigt"],
    enabled: !!bericht && isAdmin,
  });
  const [umfang, setUmfang] = useState<ReiheUmfang>(() => ladeSession<ReiheUmfang>(REIHE_KEY, "wartend_alle"));
  useEffect(() => speichereSession(REIHE_KEY, umfang), [umfang]);
  const reihe = useMemo(() => {
    const name = (b: (typeof periodeBerichte)[number]) =>
      `${b.mitarbeiter?.nachname ?? ""} ${b.mitarbeiter?.vorname ?? ""}`.trim();
    const wartet = (b: (typeof periodeBerichte)[number]) =>
      b.status === "unterschrieben" || b.status === "bestaetigt" || b.id === id;
    let liste =
      umfang === "wartend_alle"
        ? [...wartendeAlle]
        : periodeBerichte.filter((b) => umfang === "periode" || wartet(b));
    // Der gerade offene Bericht gehört immer dazu (auch frisch versendet).
    if (bericht && !liste.some((b) => b.id === bericht.id)) liste = [...liste, bericht];
    // Älteste Periode zuerst, darin alphabetisch.
    return liste.sort(
      (a, b) =>
        a.jahr - b.jahr || a.monat - b.monat || a.teil - b.teil || name(a).localeCompare(name(b), "de-AT"),
    );
  }, [periodeBerichte, wartendeAlle, umfang, id, bericht]);
  /** Bestätigt, aber noch nicht raus — in der aktuellen Reihe. */
  const bestaetigtOffen = reihe.filter((b) => b.status === "bestaetigt");
  // Neuer Bericht in der Reihe: oben anfangen.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [id]);
  const { letzte: letzteErinnerung, vermerken: erinnerungVermerken } = useLetzteErinnerung(
    bericht?.status === "offen" && isAdmin ? [bericht.mitarbeiter_id] : [],
  );

  const geaendert = useMemo(
    () => geaenderteTage(bericht?.snapshot as BerichtSnapshot | undefined, tage, bericht?.status),
    [bericht?.snapshot, tage, bericht?.status],
  );

  const tagByIso = useMemo(() => {
    const m = new Map<string, StundenTagFull>();
    for (const t of tage) m.set(t.tag.datum, t);
    return m;
  }, [tage]);

  const periodeTage = useMemo(() => {
    if (!bericht) return [] as { iso: string; tag: number; wd: string; frei: boolean }[];
    const out: { iso: string; tag: number; wd: string; frei: boolean }[] = [];
    const d = new Date(bericht.von_datum + "T00:00:00");
    const end = new Date(bericht.bis_datum + "T00:00:00");
    while (d <= end) {
      const iso = localIso(d);
      // Sonn- und Feiertage hervorheben (J. Maurer 02.11.).
      const info = tagInfo(d);
      out.push({ iso, tag: d.getDate(), wd: info.wd, frei: info.frei });
      d.setDate(d.getDate() + 1);
    }
    return out;
  }, [bericht]);

  /** Ausnahmeregelung je Person: Firma-Stunden stehen als Baustelle (J. Maurer 02.12.2026). */
  const firmaAlsBaustelle = !!(bericht?.mitarbeiter as any)?.bsb_firma_als_baustelle;
  const rows = useMemo(
    () => baueRasterZeilen(tage, baustelleMap as Map<string, any>, firmaAlsBaustelle),
    [tage, baustelleMap, firmaAlsBaustelle],
  );

  const zulagenAgg = useMemo(
    () => aggregiereZulagen(tage, zulagenTypen),
    [tage, zulagenTypen],
  );
  const fahrtgeldAgg = useMemo(() => aggregiereFahrtgeld(tage), [tage]);
  /** Fahrgeld + Zulagen je Tag als Zeilen unter der Summe (J. Maurer 23.10.). */
  const zusatzZeilen = useMemo(() => zusatzZeilenJeTag(tage, zulagenTypen), [tage, zulagenTypen]);

  /** Kompakte Versand-Vorschau: Stunden pro Baustelle + Gesamtsumme. Nur
   *  Arbeit (Baustelle/Firma) wird summiert — Abwesenheiten zählen nicht. */
  const versandPreview = useMemo(() => {
    const arbeit = rows.filter(
      (r) => r.art === "baustelle" || r.art === "firma",
    );
    const items = arbeit.map((r) => ({
      key: r.key,
      label: r.label,
      kostenstelle: r.kostenstelle,
      stunden: [...r.perDay.values()].reduce((s, v) => s + v, 0),
    }));
    const gesamt = items.reduce((s, i) => s + i.stunden, 0);
    return { items, gesamt };
  }, [rows]);

  if (isLoading) {
    return (
      <div className="p-6 flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Lade Bericht…
      </div>
    );
  }
  if (!bericht) {
    return (
      <div className="p-6 space-y-3">
        <p className="text-sm text-muted-foreground">
          Bericht nicht gefunden oder kein Zugriff.
        </p>
        <Button variant="outline" onClick={() => zurueck(navigate)}>
          <ChevronLeft className="h-4 w-4 mr-1" /> Zurück
        </Button>
      </div>
    );
  }

  // Versendet, aber nicht im Archiv (Ablage im Browser gescheitert oder
  // Bericht von vor dem Archiv)? Dann kann das Büro es hier nachholen.
  const archivFehlt = archivStand === 0 && bericht.status === "versendet" && isAdmin;
  const insArchiv = async () => {
    setArchivBusy(true);
    try {
      const { doc, maName: name } = await buildBerichtPdf(bericht.id);
      const monatLang = new Date(bericht.jahr, bericht.monat - 1, 1).toLocaleDateString("de-AT", { month: "long", year: "numeric" });
      await archiviereBericht({
        art: "stundenbericht",
        mitarbeiterId: bericht.mitarbeiter_id,
        jahr: bericht.jahr,
        monat: bericht.monat,
        teil: bericht.teil,
        periodeLabel: `${monatLang} · Teil ${bericht.teil === 1 ? "I" : "II"}`,
        dateiname: `Stundenbericht ${bericht.jahr}-${String(bericht.monat).padStart(2, "0")} Teil ${bericht.teil === 1 ? "I" : "II"} ${name}.pdf`,
        doc,
        berichtId: bericht.id,
      });
      toast({ title: "Im Archiv abgelegt", description: "Die Kopie nach SharePoint folgt automatisch." });
      qc.invalidateQueries({ queryKey: ["bericht_archiv_stand", bericht.id] });
    } catch (e) {
      toast({ variant: "destructive", title: "Nicht archiviert", description: (e as Error).message });
    } finally {
      setArchivBusy(false);
    }
  };

  const istEigentuemer = bericht.mitarbeiter_id === user?.id;
  /** Alter Bericht, von der Verwaltung ohne Unterschrift als erledigt markiert
   *  (J. Maurer, 02.12.2026) — wartet nicht mehr, kein Unterschreiben/Erinnern. */
  const erledigt = istErledigtOhneUnterschrift(bericht);
  const erledigtAm = (bericht as any).erledigt_ohne_unterschrift_am as string | null | undefined;
  const editierbar =
    (bericht.status === "offen" && istEigentuemer && !erledigt) ||
    (bericht.status === "unterschrieben" && isAdmin);
  /** Vom Büro bestätigt — die geänderten Tage werden grün statt gelb,
   *  weil sie nochmal durchgeschaut + freigegeben wurden. */
  const geprueft =
    bericht.status === "bestaetigt" || bericht.status === "versendet";
  const kannUnterschreiben = bericht.status === "offen" && istEigentuemer && !erledigt;
  const kannErledigen = bericht.status === "offen" && !erledigt && isAdmin;
  const kannWiederOeffnen = erledigt && isAdmin;
  const kannBestaetigen = bericht.status === "unterschrieben" && isAdmin;
  // NUR 'bestaetigt' zeigt den Senden-Knopf. Für 'versendet' blendete die
  // App früher „Erneut ans Büro senden" ein — die Edge Function lehnt einen
  // bereits versendeten Bericht aber IMMER ab (Doppel-Mail-Schutz), der
  // Knopf schlug also garantiert fehl. Ein echtes Re-Send bräuchte einen
  // eigenen, bewussten Weg; bis dahin kein irreführender Knopf.
  const kannReVersenden = bericht.status === "bestaetigt" && isAdmin;
  /** Verwaltung setzt einen unterschriebenen Bericht zurück, damit der
   *  Mitarbeiter selbst ändern und nochmal unterschreiben kann (J. Maurer, 01.12.2026). */
  const kannZuruecksetzen = bericht.status !== "offen" && isAdmin;
  const zurueckgesetztAm = (bericht as any).zurueckgesetzt_am as string | null | undefined;

  const maName = bericht.mitarbeiter
    ? `${bericht.mitarbeiter.vorname ?? ""} ${bericht.mitarbeiter.nachname ?? ""}`.trim()
    : "Mitarbeiter";
  const monatName = new Date(bericht.jahr, bericht.monat - 1, 1).toLocaleDateString(
    "de-AT",
    { month: "long" },
  );
  const teilLabel =
    bericht.teil === 1 ? "Teil I (1.–16.)" : "Teil II (17.–Monatsende)";
  const badge = erledigt
    ? { label: "Erledigt (ohne Unterschrift)", cls: "bg-zinc-100 text-zinc-600 border-zinc-300" }
    : STATUS_BADGE[bericht.status];

  const openTag = (iso: string) => {
    if (!editierbar) return;
    setEditTag(tagByIso.get(iso) ?? leererTag(bericht.mitarbeiter_id, iso));
  };

  const onTagSaved = async (iso: string) => {
    await qc.invalidateQueries({ queryKey: ["stunden_tage_list"] });
    await logBerichtAenderung(
      bericht.id,
      "tag_geaendert",
      `Tag ${fmtTag(iso)} bearbeitet`,
    );
    qc.invalidateQueries({ queryKey: ["stunden_bericht", bericht.id] });
  };

  const handleUnterschrift = async (dataUrl: string) => {
    if (wahlUngespeichert) {
      toast({
        variant: "destructive",
        title: "Überstunden",
        description: "Bitte bei „Auszahlen“ die Stunden eintragen oder eine andere Wahl treffen.",
      });
      return;
    }
    if (
      !window.confirm(
        "Bericht unterschreiben und abschicken? Danach kannst du nichts mehr ändern – nur das Büro kann ihn dir nochmal zum Ändern freigeben.",
      )
    )
      return;
    try {
      await aktionen.unterschreiben.mutateAsync({ id: bericht.id, unterschrift: dataUrl });
      setSignOpen(false);
      toast({
        title: "Abgeschickt",
        description: "Der Bericht wurde unterschrieben und an das Büro übermittelt.",
      });
    } catch (e) {
      toast({ variant: "destructive", title: "Fehler", description: (e as Error).message });
    }
  };

  /** Klick auf „Bestätigen & ans Büro senden" — zuerst Unterschrift des
   *  Büro-/Maurer-Users sammeln, dann Versand-Dialog öffnen. Die
   *  Signatur wird mit dem Versand zur RPC durchgereicht. */
  const idx = reihe.findIndex((b) => b.id === bericht.id);
  const vorher = idx > 0 ? reihe[idx - 1] : null;
  const naechster = idx >= 0 && idx < reihe.length - 1 ? reihe[idx + 1] : null;
  const springe = (zielId: string) => navigate(`/stundenbericht/${zielId}`, { replace: true });

  /** Nur bestätigen (Wunsch J. Maurer 23.10.: getrennt vom Versand). */
  const bestaetigeJetzt = async (unterschrift: string) => {
    setBestaetigtBusy(true);
    try {
      const { error } = await (supabase as any).rpc("stunden_bericht_bestaetigen", {
        p_id: bericht.id,
        p_unterschrift: unterschrift,
      });
      if (error) throw error;
      gemerkteBueroUnterschrift = unterschrift;
      await qc.invalidateQueries({ queryKey: ["stunden_bericht"] });
      await qc.invalidateQueries({ queryKey: ["stunden_berichte"] });
      toast({
        title: "Bestätigt",
        description: naechster ? "Weiter zum nächsten Bericht." : "Versenden geht über „Ans Büro senden“.",
      });
      if (naechster) springe(naechster.id);
    } catch (e) {
      toast({ variant: "destructive", title: "Nicht bestätigt", description: (e as Error).message });
    } finally {
      setBestaetigtBusy(false);
    }
  };
  const handleNurBestaetigen = () => {
    if (gemerkteBueroUnterschrift) {
      void bestaetigeJetzt(gemerkteBueroUnterschrift);
      return;
    }
    setSignZweck("bestaetigen");
    setBueroSignOpen(true);
  };
  /** Ans Büro senden: unterschriebene brauchen die Büro-Unterschrift
   *  (wird dabei mitbestätigt), bestätigte gehen direkt. */
  const handleBestaetigen = () => {
    setVersandIds(null);
    if (bericht.status === "bestaetigt") {
      setVersendenOpen(true);
      return;
    }
    setSignZweck("senden");
    setBueroSignOpen(true);
  };
  const bestaetigteVersenden = () => {
    setVersandIds(bestaetigtOffen.map((b) => b.id));
    setBueroSignature(null);
    setVersendenOpen(true);
  };


  const handleDownload = async () => {
    setDownloadBusy(true);
    try {
      const { doc, fileName } = await buildBerichtPdf(bericht.id);
      // Fürs Büro kommen Zulagen-Zettel und Krankenzettel mit (J. Maurer, 04.11.2026).
      const dazu = isAdmin
        ? await ladeBeilagen({
            mitarbeiterId: bericht.mitarbeiter_id,
            von: bericht.von_datum,
            bis: bericht.bis_datum,
            berichtId: bericht.id,
            berichtDatei: fileName,
          })
        : [];
      if (dazu.length === 0) doc.save(fileName);
      else await zipHerunterladen([{ name: fileName, inhalt: doc.output("blob") }, ...dazu], fileName.replace(/\.pdf$/, ""));
    } catch (e) {
      toast({ variant: "destructive", title: "PDF-Fehler", description: (e as Error).message });
    } finally {
      setDownloadBusy(false);
    }
  };

  const zurUnterschriftZuruecksetzen = async () => {
    const hinweis =
      bericht.status === "versendet"
        ? `\n\nDer Bericht ist schon ans Büro versendet – nach der neuen Unterschrift muss er nochmal bestätigt und gesendet werden.`
        : bericht.status === "bestaetigt"
          ? `\n\nDie Bestätigung wird dabei aufgehoben.`
          : "";
    if (
      !window.confirm(
        `Bericht von ${maName} zur nochmaligen Unterschrift zurücksetzen?\n\n${maName} kann dann die Stunden selbst ändern und muss neu unterschreiben. Was er ändert, ist danach gelb markiert.${hinweis}`,
      )
    )
      return;
    setZuruecksetzenBusy(true);
    try {
      const { error } = await (supabase as any).rpc("stunden_bericht_zur_unterschrift", { p_id: bericht.id });
      if (error) throw error;
      await qc.invalidateQueries({ queryKey: ["stunden_bericht"] });
      await qc.invalidateQueries({ queryKey: ["stunden_berichte"] });
      toast({
        title: "Zurückgesetzt",
        description: `${maName} sieht den Bericht jetzt wieder zum Unterschreiben. Mit „An Unterschrift erinnern“ kannst du ihm Bescheid geben.`,
      });
    } catch (e) {
      toast({ variant: "destructive", title: "Nicht zurückgesetzt", description: (e as Error).message });
    } finally {
      setZuruecksetzenBusy(false);
    }
  };

  /** Alte Berichte ohne Unterschrift abhaken bzw. wieder öffnen (J. Maurer, 02.12.2026). */
  const erledigtSetzen = async (wert: boolean) => {
    const frage = wert
      ? `Bericht von ${maName} ohne Unterschrift als erledigt markieren?\n\nEr verschwindet aus der Warteliste, ${maName} wird nicht mehr erinnert. Es wird nichts bestätigt, versendet oder aufs Zeitausgleich-Konto gebucht.`
      : `Bericht von ${maName} wieder auf Unterschrift warten lassen?\n\n${maName} sieht ihn dann wieder zum Unterschreiben.`;
    if (!window.confirm(frage)) return;
    setErledigtBusy(true);
    try {
      const { error } = await (supabase as any).rpc("stunden_bericht_erledigt_setzen", { p_id: bericht.id, p_erledigt: wert });
      if (error) throw error;
      await qc.invalidateQueries({ queryKey: ["stunden_bericht"] });
      await qc.invalidateQueries({ queryKey: ["stunden_berichte"] });
      toast({ title: wert ? "Als erledigt markiert" : "Wartet wieder auf Unterschrift" });
    } catch (e) {
      toast({ variant: "destructive", title: "Nicht geändert", description: (e as Error).message });
    } finally {
      setErledigtBusy(false);
    }
  };

  const handleBueroUnterschrift = (dataUrl: string) => {
    setBueroSignOpen(false);
    if (signZweck === "bestaetigen") {
      void bestaetigeJetzt(dataUrl);
      return;
    }
    gemerkteBueroUnterschrift = dataUrl;
    setBueroSignature(dataUrl);
    setVersendenOpen(true);
  };

  const periodeLabel = `${new Date(bericht.von_datum).toLocaleDateString(
    "de-AT",
  )} – ${new Date(bericht.bis_datum).toLocaleDateString("de-AT")}`;

  /** Kompakte Versand-Vorschau für „Bestätigen & ans Büro senden". Wird
   *  oberhalb der Aktionen (Desktop) und im Mobile-Sticky-Footer gerendert. */
  const versandPreviewBlock =
    kannBestaetigen && versandPreview.items.length > 0 ? (
      <div className="rounded-lg border bg-muted/40 p-3 space-y-1.5">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Versand-Vorschau · {periodeLabel}
        </div>
        <div className="space-y-0.5 text-xs">
          {versandPreview.items.map((it) => (
            <div
              key={it.key}
              className="flex items-center justify-between gap-2 tabular-nums"
            >
              <span className="truncate">
                BVH {it.label}
                {it.kostenstelle ? (
                  <span className="text-muted-foreground">
                    {" "}
                    · KST {it.kostenstelle}
                  </span>
                ) : null}
              </span>
              <span className="font-medium shrink-0">
                {fmtHNum(it.stunden)} h
              </span>
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between border-t pt-1.5 text-sm font-semibold tabular-nums">
          <span>Gesamt</span>
          <span>{fmtHNum(versandPreview.gesamt)} h</span>
        </div>
      </div>
    ) : null;

  const handlePdf = async () => {
    setPdfBusy(true);
    try {
      const { doc } = await buildBerichtPdf(bericht.id);
      window.open(doc.output("bloburl") as unknown as string, "_blank");
    } catch (e) {
      toast({
        variant: "destructive",
        title: "PDF-Fehler",
        description: (e as Error).message,
      });
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <div className="space-y-4 max-w-5xl mx-auto pb-44 lg:pb-6">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon" onClick={() => zurueck(navigate)}>
          <ChevronLeft className="h-5 w-5" />
        </Button>
        <PageHeader title="Baustellenstundenbericht" />
      </div>

      {isAdmin && reihe.length > 0 && (
        <Card className="border-primary/30 bg-primary/5">
          <CardContent className="p-3 space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <Button
                variant="outline"
                size="sm"
                className="h-9 w-9 p-0"
                disabled={!vorher}
                onClick={() => vorher && springe(vorher.id)}
                aria-label="Vorheriger Bericht"
                title={vorher ? `${vorher.mitarbeiter?.nachname ?? ""} ${vorher.mitarbeiter?.vorname ?? ""}` : undefined}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <select
                className="h-9 flex-1 min-w-[12rem] rounded-md border bg-background px-2 text-sm"
                value={bericht.id}
                onChange={(e) => springe(e.target.value)}
                aria-label="Bericht wählen"
              >
                {reihe.map((b, i) => (
                  <option key={b.id} value={b.id}>
                    {i + 1}/{reihe.length} · {b.mitarbeiter?.nachname ?? ""} {b.mitarbeiter?.vorname ?? ""}
                    {umfang === "wartend_alle" ? ` (${MONAT_KURZ[b.monat - 1]} ${b.teil === 1 ? "I" : "II"})` : ""}
                    {" — "}
                    {istErledigtOhneUnterschrift(b) ? "erledigt (ohne Unterschrift)" : STATUS_KURZ[b.status]}
                  </option>
                ))}
              </select>
              <Button
                variant="outline"
                size="sm"
                className="h-9 w-9 p-0"
                disabled={!naechster}
                onClick={() => naechster && springe(naechster.id)}
                aria-label="Nächster Bericht"
                title={naechster ? `${naechster.mitarbeiter?.nachname ?? ""} ${naechster.mitarbeiter?.vorname ?? ""}` : undefined}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
              <select
                className="h-9 rounded-md border bg-background px-2 text-xs"
                value={umfang}
                onChange={(e) => setUmfang(e.target.value as ReiheUmfang)}
                aria-label="Welche Berichte"
              >
                <option value="wartend_alle">Alle wartenden (alle Monate)</option>
                <option value="wartend_periode">Wartende dieser Periode</option>
                <option value="periode">Alle dieser Periode</option>
              </select>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {kannBestaetigen && (
                <Button size="sm" className="h-9" onClick={handleNurBestaetigen} disabled={bestaetigtBusy}>
                  {bestaetigtBusy ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Check className="h-4 w-4 mr-1.5" />}
                  Bestätigen{naechster ? " — weiter" : ""}
                  {naechster && <ChevronRight className="h-4 w-4 ml-0.5" />}
                </Button>
              )}
              {bestaetigtOffen.length > 0 && (
                <Button size="sm" variant={kannBestaetigen ? "outline" : "default"} className="h-9" onClick={bestaetigteVersenden}>
                  <Mail className="h-4 w-4 mr-1.5" />
                  Bestätigte ans Büro senden ({bestaetigtOffen.length})
                </Button>
              )}
              <span className="text-[11px] text-muted-foreground">
                {kannBestaetigen
                  ? "„Bestätigen“ springt gleich zum Nächsten (unterschreiben nur beim ersten Mal). Am Ende alle Bestätigten in einer Mail senden."
                  : "Älteste Periode zuerst, darin alphabetisch."}
              </span>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Kopf */}
      <Card>
        <CardContent className="p-4 space-y-3">
          <div className="flex items-start justify-between gap-2 flex-wrap">
            <div>
              <div className="text-base font-bold">
                {monatName} {bericht.jahr} · {teilLabel}
              </div>
              <div className="text-sm text-muted-foreground">{maName}</div>
            </div>
            <div className="flex flex-col items-end gap-1.5">
              <Badge variant="outline" className={badge.cls}>
                {badge.label}
              </Badge>
              {isAdmin && bericht.status === "offen" && !erledigt && (
                <Button size="sm" variant="outline" className="h-8" onClick={() => setErinnernOffen(true)}>
                  <BellRing className="h-3.5 w-3.5 mr-1.5" /> An Unterschrift erinnern
                </Button>
              )}
              {isAdmin && bericht.status === "offen" && !erledigt && letzteErinnerung[bericht.mitarbeiter_id] && (
                <span className="text-[11px] text-muted-foreground">
                  zuletzt erinnert am {fmtTs(letzteErinnerung[bericht.mitarbeiter_id])}
                </span>
              )}
            </div>
          </div>
          {(bericht.unterschrieben_am ||
            bericht.bestaetigt_am ||
            bericht.versendet_am) && (
            <div className="rounded-md border bg-muted/30 px-3 py-2 text-xs space-y-1">
              {bericht.unterschrieben_am && (
                <div>
                  Du hast am{" "}
                  <span className="font-semibold">
                    {fmtTs(bericht.unterschrieben_am)}
                  </span>{" "}
                  unterschrieben.
                </div>
              )}
              {bericht.bestaetigt_am && (
                <div>
                  Vom Büro bestätigt am{" "}
                  <span className="font-semibold">
                    {fmtTs(bericht.bestaetigt_am)}
                  </span>
                  .
                </div>
              )}
              {bericht.versendet_am && (
                <div>
                  Ans Büro versendet am{" "}
                  <span className="font-semibold">
                    {fmtTs(bericht.versendet_am)}
                  </span>
                  {bericht.versendet_an_mail ? (
                    <>
                      {" "}
                      an{" "}
                      <span className="font-semibold">
                        {bericht.versendet_an_mail}
                      </span>
                    </>
                  ) : null}
                  .
                </div>
              )}
            </div>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
            <div>
              <div className="text-muted-foreground">Pers.-Nr.</div>
              <div className="font-medium">{bericht.mitarbeiter?.pers_nr ?? "—"}</div>
            </div>
            <div>
              <div className="text-muted-foreground">Austritt</div>
              <div className="font-medium">—</div>
            </div>
            <div>
              <div className="text-muted-foreground">Zeitraum</div>
              <div className="font-medium">
                {new Date(bericht.von_datum).toLocaleDateString("de-AT")} –{" "}
                {new Date(bericht.bis_datum).toLocaleDateString("de-AT")}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {erledigt && (
        <div className="rounded-lg border border-zinc-300 bg-zinc-50 p-3 flex items-center gap-2 flex-wrap text-sm text-zinc-700">
          <Check className="h-4 w-4 shrink-0" />
          <span className="flex-1">
            Von der Verwaltung ohne Unterschrift als erledigt markiert
            {erledigtAm ? ` (${fmtTs(erledigtAm)})` : ""}. Keine Bestätigung, kein Versand, keine Zeitausgleich-Buchung.
          </span>
        </div>
      )}

      {archivFehlt && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 flex items-center gap-2 flex-wrap text-sm text-amber-900">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
          <span className="flex-1">Versendet, aber noch nicht im Berichte-Archiv.</span>
          <Button size="sm" className="h-8" onClick={insArchiv} disabled={archivBusy}>
            Ins Archiv legen
          </Button>
        </div>
      )}

      {/* Geändert-Hinweis — gelb solange offen, grün sobald Büro bestätigt hat */}
      {geaendert.size > 0 && (() => {
        const geprueft =
          bericht.status === "bestaetigt" || bericht.status === "versendet";
        const cls = geprueft
          ? "border-emerald-400 bg-emerald-50 text-emerald-900"
          : "border-amber-300 bg-amber-50 text-amber-900";
        const iconCls = geprueft ? "text-emerald-700" : "text-amber-700";
        const nachWas = zurueckgesetztAm
          ? "seit der ersten Unterschrift"
          : bericht.status === "offen"
            ? "nach Erstellung"
            : "nach der Unterschrift";
        const text =
          geaendert.size === 1
            ? `1 Tag wurde ${nachWas} geändert`
            : `${geaendert.size} Tage wurden ${nachWas} geändert`;
        return (
          <div className={`rounded-lg border p-3 flex items-center gap-2 ${cls}`}>
            <AlertTriangle className={`h-4 w-4 shrink-0 ${iconCls}`} />
            <span className="text-sm">
              {text}
              {geprueft
                ? " — vom Büro bestätigt, grün markiert."
                : " — gelb markiert, bitte vor dem Abschicken nochmal prüfen."}
            </span>
          </div>
        );
      })()}

      {/* Mobile: Tag-Card-Liste (vertikal) */}
      <div className="lg:hidden space-y-2">
        {editierbar && (
          <div className="text-xs text-muted-foreground px-1">
            Tippen auf eine Tages-Card öffnet den Tages-Editor.
          </div>
        )}
        {periodeTage.length === 0 && (
          <Card>
            <CardContent className="p-6 text-center text-sm text-muted-foreground">
              Keine Periode geladen.
            </CardContent>
          </Card>
        )}
        {periodeTage.map((d) => {
          const tag = tagByIso.get(d.iso);
          const istGeaendert = geaendert.has(d.iso);
          const istFrei = d.frei;
          const summe =
            tag?.taetigkeiten.reduce(
              (s, e) =>
                e.art === "baustelle" || e.art === "firma"
                  ? s + Number(e.stunden || 0)
                  : s,
              0,
            ) ?? 0;
          const datumLabel = new Date(d.iso + "T00:00:00").toLocaleDateString(
            "de-AT",
            { day: "2-digit", month: "2-digit" },
          );
          return (
            <Card
              key={d.iso}
              onClick={() => openTag(d.iso)}
              className={`${editierbar ? "cursor-pointer active:scale-[0.995] transition" : ""} ${
                istGeaendert
                  ? geprueft
                    ? "border-emerald-400 bg-emerald-50"
                    : "border-amber-400 bg-amber-50"
                  : istFrei
                  ? "bg-muted/30"
                  : ""
              }`}
            >
              <CardContent className="p-3 space-y-1.5">
                <div className="flex items-center gap-2">
                  <div className="text-sm font-bold">
                    {d.wd} {datumLabel}
                  </div>
                  {istGeaendert && (
                    <Badge
                      variant="outline"
                      className={`text-[10px] ${
                        geprueft
                          ? "border-emerald-500 text-emerald-800 bg-emerald-100"
                          : "border-amber-500 text-amber-800 bg-amber-100"
                      }`}
                    >
                      {geprueft ? "geprüft" : "geändert"}
                    </Badge>
                  )}
                  {istFrei && !tag?.taetigkeiten.length && (
                    <span className="text-[11px] text-muted-foreground">
                      Wochenende
                    </span>
                  )}
                  {summe > 0 && (
                    <div className="ml-auto text-sm font-semibold tabular-nums">
                      Σ {fmtHNum(summe)} h
                    </div>
                  )}
                </div>
                {tag && tag.taetigkeiten.length > 0 ? (
                  <div className="space-y-1">
                    {tag.taetigkeiten.map((e, idx) => {
                      const istArbeit =
                        e.art === "baustelle" || e.art === "firma";
                      const baustelle = e.baustelle_id
                        ? baustelleMap.get(e.baustelle_id)
                        : null;
                      // Schlechtwetter mit Baustelle und Adresse wie Tabelle/PDF
                      // (J. Maurer 02.11.).
                      const istSw = e.art === "schlechtwetter" && !!baustelle;
                      // Ausnahmeregelung: Firma auf Baustellen-KST = Baustelle (J. Maurer 02.12.2026)
                      const firmaAufBaustelle =
                        firmaAlsBaustelle && e.art === "firma" && !!baustelle && baustelle.kategorie !== "intern";
                      const label =
                        e.art === "baustelle" || firmaAufBaustelle
                          ? baustelle?.bvh_name ?? "Baustelle"
                          : istSw
                            ? schlechtwetterLabel(baustelle)
                            : STATUS_LABEL[e.art];
                      const kst = baustelle?.kostenstelle ?? "";
                      return (
                        <div
                          key={e.id ?? idx}
                          className="flex items-center gap-2 text-xs border-l-2 border-primary/30 pl-2"
                        >
                          <div className="flex-1 min-w-0">
                            <div className={`font-medium ${istSw ? "break-words" : "truncate"}`}>
                              {label}
                            </div>
                            {kst && (
                              <div className="text-[10px] text-muted-foreground">
                                KST {kst}
                              </div>
                            )}
                          </div>
                          {istArbeit ? (
                            <div className="font-medium tabular-nums shrink-0">
                              {fmtHNum(Number(e.stunden || 0))} h
                            </div>
                          ) : (
                            <Badge variant="outline" className="text-[10px] shrink-0">
                              {ABWESEND_KUERZEL[e.art] ?? STATUS_LABEL[e.art]}
                            </Badge>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  !istFrei && (
                    <div className="text-xs text-muted-foreground italic">
                      Kein Eintrag
                    </div>
                  )
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Desktop: Raster Baustelle × Tag */}
      <Card className="hidden lg:block">
        <CardContent className="p-0">
          {editierbar && (
            <div className="px-3 pt-3 text-xs text-muted-foreground">
              Tippen auf eine Tages-Spalte öffnet den Tages-Editor.
            </div>
          )}
          <div className="overflow-x-auto p-3">
            <table className="text-xs border-collapse">
              <thead>
                <tr>
                  <th className="sticky left-0 bg-card text-left px-2 py-1 border-r min-w-[150px] z-10">
                    Kostenstelle / Baustelle
                  </th>
                  {periodeTage.map((d) => (
                    <th
                      key={d.iso}
                      onClick={() => openTag(d.iso)}
                      className={`px-1 py-1 border text-center w-9 ${
                        editierbar ? "cursor-pointer" : ""
                      } ${
                        geaendert.has(d.iso)
                          ? geprueft
                            ? "bg-emerald-200"
                            : "bg-amber-200"
                          : d.frei
                          ? "bg-muted-foreground/10 text-muted-foreground"
                          : ""
                      }`}
                    >
                      <div className="font-semibold">{d.tag}</div>
                      <div
                        className={`text-[9px] ${
                          d.wd === "So" || d.wd === "Fei" ? "font-bold text-primary" : "font-normal"
                        }`}
                      >
                        {d.wd}
                      </div>
                    </th>
                  ))}
                  <th className="px-2 py-1 border text-right">Σ</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr>
                    <td
                      colSpan={periodeTage.length + 2}
                      className="text-center text-sm text-muted-foreground p-6"
                    >
                      Keine Stunden in dieser Periode erfasst.
                    </td>
                  </tr>
                )}
                {rows.map((row) => {
                  const istArbeit = row.art === "baustelle" || row.art === "firma";
                  const summe = [...row.perDay.values()].reduce((s, v) => s + v, 0);
                  return (
                    <tr key={row.key} className="border-t">
                      <td className="sticky left-0 bg-card px-2 py-1 border-r z-10">
                        <div className="font-medium leading-tight">{row.label}</div>
                        {row.kostenstelle && (
                          <div className="text-[10px] text-muted-foreground">
                            KST {row.kostenstelle}
                          </div>
                        )}
                      </td>
                      {periodeTage.map((d) => {
                        const v = row.perDay.get(d.iso);
                        return (
                          <td
                            key={d.iso}
                            onClick={() => openTag(d.iso)}
                            className={`border text-center tabular-nums ${
                              editierbar ? "cursor-pointer hover:bg-primary/5" : ""
                            } ${
                              geaendert.has(d.iso)
                                ? geprueft
                                  ? "bg-emerald-100"
                                  : "bg-amber-100"
                                : d.frei
                                ? "bg-muted-foreground/5"
                                : ""
                            }`}
                          >
                            {v === undefined
                              ? ""
                              : istArbeit
                              ? fmtHNum(v)
                              : ABWESEND_KUERZEL[row.art] ?? "✓"}
                          </td>
                        );
                      })}
                      <td className="border px-2 text-right tabular-nums font-semibold">
                        {istArbeit ? fmtHNum(summe) : ""}
                      </td>
                    </tr>
                  );
                })}
                {rows.length > 0 && (
                  <tr className="border-t-2 bg-muted/40 font-semibold">
                    <td className="sticky left-0 bg-muted/40 px-2 py-1 border-r z-10">
                      Summe
                    </td>
                    {periodeTage.map((d) => {
                      let s = 0;
                      for (const r of rows) {
                        if (r.art === "baustelle" || r.art === "firma")
                          s += r.perDay.get(d.iso) ?? 0;
                      }
                      return (
                        <td
                          key={d.iso}
                          className={`border text-center tabular-nums text-[10px] ${
                            geaendert.has(d.iso)
                              ? geprueft
                                ? "bg-emerald-100"
                                : "bg-amber-100"
                              : ""
                          }`}
                        >
                          {s > 0 ? fmtHNum(s) : ""}
                        </td>
                      );
                    })}
                    <td className="border px-2 text-right tabular-nums">
                      {fmtHNum(
                        rows
                          .filter((r) => r.art === "baustelle" || r.art === "firma")
                          .reduce(
                            (s, r) =>
                              s + [...r.perDay.values()].reduce((a, v) => a + v, 0),
                            0,
                          ),
                      )}
                    </td>
                  </tr>
                )}
                {zusatzZeilen.map((z) => (
                  <tr key={`z:${z.label}`} className="border-t">
                    <td className="sticky left-0 bg-card px-2 py-1 border-r z-10 italic">{z.label}</td>
                    {periodeTage.map((d) => {
                      const v = z.perDay.get(d.iso);
                      return (
                        <td
                          key={d.iso}
                          onClick={() => openTag(d.iso)}
                          className={`border text-center tabular-nums text-[11px] ${
                            editierbar ? "cursor-pointer hover:bg-primary/5" : ""
                          } ${d.frei ? "bg-muted-foreground/5" : ""}`}
                        >
                          {v === undefined ? "" : fmtHNum(v)}
                        </td>
                      );
                    })}
                    <td className="border px-2 text-right tabular-nums">{z.summe > 0 ? fmtHNum(z.summe) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Legende */}
          <div className="px-3 pb-3 text-[11px] text-muted-foreground">
            ZA = Zeitausgleich · K = Krankenstand · U = Urlaub · F = Feiertag ·
            SW = Schlechtwetter · S = Sozialstunden
          </div>
        </CardContent>
      </Card>

      {/* Zulagen */}
      {(zulagenAgg.length > 0 || fahrtgeldAgg.stunden > 0) && (
        <Card>
          <CardContent className="p-4 space-y-1">
            <div className="text-xs font-semibold uppercase text-muted-foreground">
              Zulagen
            </div>
            {zulagenAgg.map((z) => (
              <div key={z.bezeichnung} className="flex justify-between text-sm tabular-nums">
                <span>{z.bezeichnung}</span>
                <span className="font-medium">
                  {fmtHNum(z.summe_stunden)} h · {z.anzahl_tage} Tag
                  {z.anzahl_tage === 1 ? "" : "e"}
                </span>
              </div>
            ))}
            {fahrtgeldAgg.stunden > 0 && (
              <div className="flex justify-between text-sm tabular-nums">
                <span>Fahrtgeld</span>
                <span className="font-medium">
                  {fmtHNum(fahrtgeldAgg.stunden)} h · {fahrtgeldAgg.tage} Tag
                  {fahrtgeldAgg.tage === 1 ? "" : "e"}
                </span>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Überstunden ansparen/auszahlen am Monatsende (J. Maurer 02.12.2026) */}
      <UeberstundenWahlCard
        bericht={bericht as any}
        bearbeitbar={
          (bericht.status === "offen" && istEigentuemer && !erledigt) ||
          (isAdmin && (bericht.status === "offen" || bericht.status === "unterschrieben"))
        }
        onUngespeichert={setWahlUngespeichert}
      />

      {/* Unterschriften */}
      <Card>
        <CardContent className="p-4 grid sm:grid-cols-2 gap-4">
          <div className="space-y-1">
            <div className="text-xs font-semibold uppercase text-muted-foreground">
              Aufgestellt (Mitarbeiter)
            </div>
            {bericht.unterschrift_data ? (
              <>
                <img
                  src={bericht.unterschrift_data}
                  alt="Unterschrift"
                  className="h-16 border rounded bg-white"
                />
                <div className="text-xs text-muted-foreground">
                  {maName} ·{" "}
                  {bericht.unterschrieben_am
                    ? new Date(bericht.unterschrieben_am).toLocaleDateString("de-AT")
                    : ""}
                </div>
              </>
            ) : (
              <div className="text-sm text-muted-foreground italic">
                Noch nicht unterschrieben
              </div>
            )}
          </div>
          <div className="space-y-1">
            <div className="text-xs font-semibold uppercase text-muted-foreground">
              Geprüft (Büro)
            </div>
            {(bericht as any).bestaetigt_unterschrift_data ? (
              <>
                <img
                  src={(bericht as any).bestaetigt_unterschrift_data}
                  alt="Büro-Unterschrift"
                  className="h-16 border rounded bg-white"
                />
                <div className="text-xs text-muted-foreground">
                  Bestätigt am{" "}
                  {bericht.bestaetigt_am
                    ? new Date(bericht.bestaetigt_am).toLocaleDateString("de-AT")
                    : ""}
                </div>
              </>
            ) : bericht.bestaetigt_am ? (
              <div className="text-sm">
                Bestätigt am{" "}
                {new Date(bericht.bestaetigt_am).toLocaleDateString("de-AT")}
              </div>
            ) : (
              <div className="text-sm text-muted-foreground italic">
                Noch nicht geprüft
              </div>
            )}
            {bericht.versendet_am && (
              <div className="text-xs text-emerald-700">
                Versendet am{" "}
                {new Date(bericht.versendet_am).toLocaleDateString("de-AT")}
                {bericht.versendet_an_mail
                  ? ` an ${bericht.versendet_an_mail}`
                  : ""}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Audit — Mobile: in <details> ein-/ausklappbar mit Tap; Desktop:
          immer aufgeklappt (open + summary als reiner Header). */}
      {bericht.aenderungen.length > 0 && (
        <Card>
          <CardContent className="p-4">
            <details open className="group">
              <summary className="text-xs font-semibold uppercase text-muted-foreground flex items-center gap-1.5 cursor-pointer lg:cursor-default list-none [&::-webkit-details-marker]:hidden">
                <History className="h-3.5 w-3.5" />
                <span>Änderungen ({bericht.aenderungen.length})</span>
                <ChevronDown className="h-3.5 w-3.5 ml-auto transition-transform group-open:rotate-180 lg:hidden" />
              </summary>
              <div className="space-y-1.5 mt-2">
                {bericht.aenderungen.map((a) => (
                  <div key={a.id} className="text-xs flex gap-2">
                    <span className="text-muted-foreground tabular-nums shrink-0">
                      {new Date(a.zeitpunkt).toLocaleString("de-AT", {
                        day: "2-digit",
                        month: "2-digit",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                    <span>{a.details ?? a.art}</span>
                  </div>
                ))}
              </div>
            </details>
          </CardContent>
        </Card>
      )}

      {/* Versand-Vorschau (Desktop) — direkt über den Aktionen, wenn der Büro-
          User bestätigen darf. So sieht er vorher, was insgesamt gebucht wird. */}
      {versandPreviewBlock && (
        <div className="hidden lg:block">{versandPreviewBlock}</div>
      )}

      {/* Aktionen — Desktop inline, Mobile als Sticky-Footer mit Safe-Area */}
      <div className="hidden lg:flex flex-wrap gap-2">
        <Button
          variant="outline"
          onClick={handlePdf}
          disabled={pdfBusy}
          className="min-w-[140px]"
        >
          {pdfBusy ? (
            <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
          ) : (
            <FileText className="h-4 w-4 mr-1.5" />
          )}
          PDF ansehen
        </Button>
        <Button variant="outline" onClick={handleDownload} disabled={downloadBusy} className="min-w-[140px]">
          {downloadBusy ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Download className="h-4 w-4 mr-1.5" />}
          PDF herunterladen
        </Button>
        {kannUnterschreiben && (
          <Button onClick={() => setSignOpen(true)} className="flex-1 min-w-[200px] h-12">
            <PenLine className="h-4 w-4 mr-1.5" />
            Unterschreiben & abschicken
          </Button>
        )}
        {kannBestaetigen && (
          <Button
            onClick={handleNurBestaetigen}
            disabled={bestaetigtBusy}
            className="flex-1 min-w-[180px] h-12"
          >
            <Check className="h-4 w-4 mr-1.5" />
            Bestätigen
          </Button>
        )}
        {(kannBestaetigen || kannReVersenden) && (
          <Button
            variant={kannReVersenden ? "default" : "outline"}
            onClick={handleBestaetigen}
            className="flex-1 min-w-[180px] h-12"
          >
            <Mail className="h-4 w-4 mr-1.5" />
            Ans Büro senden
          </Button>
        )}
        {kannZuruecksetzen && (
          <Button
            variant="outline"
            onClick={zurUnterschriftZuruecksetzen}
            disabled={zuruecksetzenBusy}
            className="min-w-[180px]"
          >
            {zuruecksetzenBusy ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <RotateCcw className="h-4 w-4 mr-1.5" />}
            Zur nochmaligen Unterschrift zurücksetzen
          </Button>
        )}
        {(kannErledigen || kannWiederOeffnen) && (
          <Button
            variant="outline"
            onClick={() => erledigtSetzen(kannErledigen)}
            disabled={erledigtBusy}
            className="min-w-[180px]"
          >
            {erledigtBusy ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : kannErledigen ? <Check className="h-4 w-4 mr-1.5" /> : <RotateCcw className="h-4 w-4 mr-1.5" />}
            {kannErledigen ? "Ohne Unterschrift als erledigt markieren" : "Wieder auf Unterschrift warten"}
          </Button>
        )}
      </div>

      {/* Mobile-Sticky-Footer mit Safe-Area-Padding */}
      <div
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-card border-t shadow-[0_-2px_10px_-2px_rgba(0,0,0,0.08)]"
        style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 10px)" }}
      >
        <div className="px-3 pt-3 pb-1 space-y-2">
          {versandPreviewBlock}
          {kannUnterschreiben && (
            <Button
              onClick={() => setSignOpen(true)}
              className="w-full h-12 text-base font-semibold"
            >
              <PenLine className="h-5 w-5 mr-2" />
              Unterschreiben & abschicken
            </Button>
          )}
          {kannBestaetigen && (
            <Button
              onClick={handleNurBestaetigen}
              disabled={bestaetigtBusy}
              className="w-full h-12 text-base font-semibold"
            >
              <Check className="h-5 w-5 mr-2" />
              Bestätigen
            </Button>
          )}
          {(kannBestaetigen || kannReVersenden) && (
            <Button
              variant={kannReVersenden ? "default" : "outline"}
              onClick={handleBestaetigen}
              className="w-full h-11 text-base font-semibold"
            >
              <Mail className="h-5 w-5 mr-2" />
              Ans Büro senden
            </Button>
          )}
          {kannZuruecksetzen && (
            <Button
              variant="outline"
              onClick={zurUnterschriftZuruecksetzen}
              disabled={zuruecksetzenBusy}
              className="w-full h-10"
            >
              {zuruecksetzenBusy ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <RotateCcw className="h-4 w-4 mr-1.5" />}
              Zur Unterschrift zurücksetzen
            </Button>
          )}
          {(kannErledigen || kannWiederOeffnen) && (
            <Button
              variant="outline"
              onClick={() => erledigtSetzen(kannErledigen)}
              disabled={erledigtBusy}
              className="w-full h-10"
            >
              {erledigtBusy ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : kannErledigen ? <Check className="h-4 w-4 mr-1.5" /> : <RotateCcw className="h-4 w-4 mr-1.5" />}
              {kannErledigen ? "Ohne Unterschrift erledigt" : "Wieder auf Unterschrift warten"}
            </Button>
          )}
          <div className="flex gap-2">
            <Button
              variant="outline"
              onClick={handlePdf}
              disabled={pdfBusy}
              className="flex-1 h-10"
            >
              {pdfBusy ? (
                <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
              ) : (
                <FileText className="h-4 w-4 mr-1.5" />
              )}
              PDF ansehen
            </Button>
            <Button variant="outline" onClick={handleDownload} disabled={downloadBusy} className="flex-1 h-10">
              {downloadBusy ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Download className="h-4 w-4 mr-1.5" />}
              Herunterladen
            </Button>
          </div>
        </div>
      </div>

      {/* Tag-Editor */}
      <TagBearbeitenDialog
        open={!!editTag}
        onOpenChange={(v) => !v && setEditTag(null)}
        tag={editTag?.tag.id ? editTag : null}
        mitarbeiterId={bericht.mitarbeiter_id}
        datum={editTag?.tag.datum ?? ""}
        mitarbeiterName={maName}
        onSaved={() => {
          if (editTag) onTagSaved(editTag.tag.datum);
        }}
      />

      {/* MA-Unterschrift („aufgestellt") */}
      <UnterschriftDialog
        open={signOpen}
        onOpenChange={setSignOpen}
        onSave={handleUnterschrift}
        titel="Bericht unterschreiben"
        busy={aktionen.unterschreiben.isPending}
      />

      {/* Büro/Maurer-Unterschrift („geprüft") — Schritt 1 von „Bestätigen
          & ans Büro senden": erst Signatur sammeln, dann Versand-Dialog. */}
      <UnterschriftDialog
        open={bueroSignOpen}
        onOpenChange={setBueroSignOpen}
        onSave={handleBueroUnterschrift}
        titel="Bestätigung unterschreiben"
      />

      {/* Versenden ans Büro (bestätigt im selben Schritt, falls nötig) */}
      <BsbVersendenDialog
        open={versendenOpen}
        onOpenChange={(o) => {
          setVersendenOpen(o);
          if (!o) setBueroSignature(null);
        }}
        berichtIds={versandIds ?? [bericht.id]}
        bueroSignature={bueroSignature}
        onSent={() => {
          setBueroSignature(null);
          setVersandIds(null);
          qc.invalidateQueries({ queryKey: ["stunden_bericht"] });
          qc.invalidateQueries({ queryKey: ["stunden_berichte"] });
        }}
      />

      <StundenberichtErinnernDialog
        open={erinnernOffen}
        onOpenChange={setErinnernOffen}
        berichte={bericht.status === "offen" ? [bericht] : []}
        onGesendet={erinnerungVermerken}
      />
    </div>
  );
}
