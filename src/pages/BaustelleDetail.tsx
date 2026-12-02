import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { suchParameterSetzen, zurueck } from "@/lib/menuGedaechtnis";
import { PageHeader } from "@/components/PageHeader";
import { BaustelleDokumente } from "@/components/BaustelleDokumente";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import {
  Building2,
  ArrowLeft,
  CalendarDays,
  Trash2,
  Plus,
  FileText,
  Banknote,
  Clock,
  ShieldCheck,
  Users,
  Pencil,
  AlertTriangle,
  ExternalLink,
  PencilRuler,
  ArrowRight,
  Download,
  Loader2,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { BaustellenmeldungForm } from "@/components/BaustellenmeldungForm";
import type { Database, BaustellenStatus } from "@/integrations/supabase/types";
import { localIso } from "@/lib/dateFmt";
import { UnterweisungTablet } from "@/components/UnterweisungTablet";
import { UnterweisungNachweis } from "@/components/UnterweisungNachweis";
import { SharePointOrdnerCard } from "@/components/baustelle/SharePointOrdnerCard";
import { nachweisAblegenWennFertig } from "@/lib/nachweisAblage";
import { unterweisungLabel } from "@/lib/unterweisungen";
import { EvaluierungFreigabe } from "@/components/evaluierung/EvaluierungFreigabe";

type Baustelle = Database["public"]["Tables"]["baustellen"]["Row"];
type Termin = Database["public"]["Tables"]["baustellen_termine"]["Row"];
type Dokument = Database["public"]["Tables"]["dokumente"]["Row"];
type Kosten = Database["public"]["Tables"]["kostenbuchungen"]["Row"];
/** Stundenzeile aus der ECHTEN Zeiterfassung (stunden_taetigkeiten).
 *  Die Alt-Tabelle stundenbuchungen wird seit der neuen Erfassung nicht
 *  mehr beschrieben — „Stunden gesamt" zeigte deshalb nicht die Stunden,
 *  die tatsächlich auf die Baustelle gebucht wurden. */
type StundenZeile = {
  id: string;
  datum: string;
  stunden: number;
  status: string;
  wer: string;
  taetigkeit: string | null;
  ausWerk: boolean;
};
type Eval = Database["public"]["Tables"]["evaluierungen"]["Row"];
type Profile = Database["public"]["Tables"]["profiles"]["Row"];
type Partie = Database["public"]["Tables"]["partien"]["Row"];

const STATUS_LABEL: Record<BaustellenStatus, string> = {
  geplant: "Geplant",
  aktiv: "Aktiv",
  pausiert: "Pausiert",
  abgeschlossen: "Abgeschlossen",
};

export default function BaustelleDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { isAdmin, hasPermission, canCreateBaustelle } = useAuth();
  /** Eine Baustelle endgültig zu löschen ist destruktiv und kaskadiert auf
   *  Berichte/Stunden/Einteilungen. Erlaubt nur Geschäftsführung — entspricht
   *  der RLS-Policy `baustellen_delete_gf_only`. */
  const canDelete = hasPermission("baustellen.delete");
  const canEditStatus = hasPermission("baustellen.edit_status");
  const canEditPartie = hasPermission("baustellen.edit_partie");
  const canEdit = hasPermission("baustellen.edit");
  const { toast } = useToast();
  const [b, setB] = useState<Baustelle | null>(null);
  const [termine, setTermine] = useState<Termin[]>([]);
  const [dokumente, setDokumente] = useState<Dokument[]>([]);
  const [kosten, setKosten] = useState<Kosten[]>([]);
  const [stunden, setStunden] = useState<StundenZeile[]>([]);
  const [evals, setEvals] = useState<Eval[]>([]);
  const [tabletOffen, setTabletOffen] = useState(false);
  // Unterweisungsnachweis als PDF (Vorlage „Gefahrenevaluierung Baustellen")
  const [pdfLaedt, setPdfLaedt] = useState<string | null>(null);
  const nachweisPdf = async (evaluierungId: string) => {
    setPdfLaedt(evaluierungId);
    try {
      const { erstelleUnterweisungNachweisPdf } = await import("@/lib/unterweisungNachweisPdf");
      const { doc, dateiname } = await erstelleUnterweisungNachweisPdf(evaluierungId);
      doc.save(dateiname);
    } catch (e) {
      toast({ variant: "destructive", title: "PDF nicht erstellt", description: (e as Error).message });
    } finally {
      setPdfLaedt(null);
    }
  };
  const [nachweisKey, setNachweisKey] = useState(0);
  const [partie, setPartie] = useState<Partie | null>(null);
  const [team, setTeam] = useState<Profile[]>([]);
  const [allPartien, setAllPartien] = useState<Partie[]>([]);
  const [terminDialog, setTerminDialog] = useState(false);
  const [kostenDialog, setKostenDialog] = useState(false);
  const [editDialog, setEditDialog] = useState(false);
  /** Planung → Ausführung übernehmen (Dialog mit dem Anlageformular). */
  const [uebernahmeOffen, setUebernahmeOffen] = useState(false);
  /** Gegenstück Planung ↔ Ausführung (für den Querverweis). */
  const [gegenstueck, setGegenstueck] = useState<{ id: string; kostenstelle: string | null; bvh_name: string } | null>(null);
  // ?tab=dokumente&ordner=91-plaene aus „Mein Tag" → direkt im richtigen Ordner
  const [activeTab, setActiveTabState] = useState<string>(
    () => new URLSearchParams(window.location.search).get("tab") || "dokumente",
  );
  // Reiter steht in der Adresse → die Seitenleiste merkt ihn sich (E. Winkler 18.11.)
  const setActiveTab = (t: string) => {
    setActiveTabState(t);
    suchParameterSetzen(navigate, { tab: t === "dokumente" ? null : t });
  };
  const [unterschriftStats, setUnterschriftStats] = useState<{
    total: number;
    done: number;
    offen: { id: string; mitarbeiter_id: string; vorname: string; nachname: string }[];
  }>({ total: 0, done: 0, offen: [] });

  const load = async () => {
    if (!id) return;
    const [bs, t, d, k, s, e] = await Promise.all([
      supabase.from("baustellen").select("*").eq("id", id).maybeSingle(),
      supabase.from("baustellen_termine").select("*").eq("baustelle_id", id).order("termin_datum"),
      supabase.from("dokumente").select("*").eq("baustelle_id", id).order("created_at", { ascending: false }),
      supabase.from("kostenbuchungen").select("*").eq("baustelle_id", id).order("datum", { ascending: false }),
      // Zuordnung wie in der Stundenauswertung: ziel_baustelle_id gewinnt
      // (Werk-Vorfertigung zählt zur Ziel-Baustelle), sonst baustelle_id.
      supabase
        .from("stunden_taetigkeiten")
        .select(
          "id, stunden, taetigkeit_freitext, baustelle_id, ziel_baustelle_id, taetigkeit:taetigkeiten_stamm(bezeichnung), tag:stunden_tage!inner(datum, status, mitarbeiter_id)",
        )
        .or(`ziel_baustelle_id.eq.${id},and(baustelle_id.eq.${id},ziel_baustelle_id.is.null)`)
        // Schlechtwetter trägt seit 02.11. die Baustelle, ist aber keine Arbeitszeit.
        .neq("art", "schlechtwetter"),
      supabase.from("evaluierungen").select("*").eq("baustelle_id", id).order("datum", { ascending: false }),
    ]);
    const baustelle = (bs.data as Baustelle) ?? null;
    if (!bs.error && !baustelle) {
      // Gibt es nicht (mehr) oder kein Zugriff — z. B. gemerkte Position einer gelöschten Baustelle
      navigate("/baustellen", { replace: true });
      return;
    }
    setB(baustelle);
    setTermine((t.data as Termin[]) ?? []);
    setDokumente((d.data as Dokument[]) ?? []);
    setKosten((k.data as Kosten[]) ?? []);
    // Namen separat auflösen — der Doppel-FK auf profiles (mitarbeiter_id
    // UND erfasst_von) macht den direkten Embed mehrdeutig.
    const maIds = Array.from(
      new Set((((s.data as any[]) ?? []).map((r) => r.tag?.mitarbeiter_id).filter(Boolean))),
    );
    const nameVon = new Map<string, string>();
    if (maIds.length > 0) {
      const { data: profs } = await supabase
        .from("profiles")
        .select("id, vorname, nachname")
        .in("id", maIds);
      ((profs as any[]) ?? []).forEach((p) => nameVon.set(p.id, `${p.nachname} ${p.vorname}`));
    }
    setStunden(
      (((s.data as any[]) ?? [])
        .map((r) => ({
          id: r.id,
          datum: r.tag?.datum ?? "",
          stunden: Number(r.stunden) || 0,
          status: r.tag?.status ?? "",
          wer: nameVon.get(r.tag?.mitarbeiter_id) ?? "",
          taetigkeit: r.taetigkeit?.bezeichnung ?? r.taetigkeit_freitext ?? null,
          ausWerk: !!r.ziel_baustelle_id,
        }))
        .sort((a, b) => b.datum.localeCompare(a.datum)) as StundenZeile[]),
    );
    setEvals((e.data as Eval[]) ?? []);
    // Selbstheilung (19.10.2026): Unterschriebene Evaluierungen ohne
    // abgelegten Nachweis jetzt nachholen — z. B. wenn das Handy beim
    // letzten Unterschreiben offline war. Tut nichts, wenn die Baustelle
    // nicht die neue Struktur hat, nicht alle unterschrieben haben oder der
    // Nachweis schon liegt.
    if ((baustelle as any)?.sharepoint_struktur === "bvh-neu") {
      for (const ev of (e.data as Eval[]) ?? []) {
        void nachweisAblegenWennFertig((ev as any).id).catch(() => undefined);
      }
    }

    const { data: allP } = await supabase.from("partien").select("*").order("name");
    setAllPartien((allP as Partie[]) ?? []);

    if (baustelle?.partie_id) {
      const partieRow = (allP as Partie[] | null)?.find((p) => p.id === baustelle.partie_id) ?? null;
      const { data: members } = await supabase
        .from("profiles")
        .select("*")
        .eq("partie_id", baustelle.partie_id)
        .order("nachname");
      setPartie(partieRow);
      setTeam((members as Profile[]) ?? []);
    } else {
      setPartie(null);
      setTeam([]);
    }

    // Unterschriften-Stats für die Pflicht-Unterweisung
    if (baustelle?.pflicht_evaluierung_id) {
      const { data: unterschriften } = await supabase
        .from("evaluierung_unterschriften")
        .select("id, mitarbeiter_id, status")
        .eq("evaluierung_id", baustelle.pflicht_evaluierung_id);
      const list = (unterschriften as any[]) ?? [];
      const offen = list.filter((u) => u.status === "offen");
      const offenIds = offen.map((u) => u.mitarbeiter_id);
      let offenWithNames: any[] = [];
      if (offenIds.length > 0) {
        const { data: profs } = await supabase
          .from("profiles")
          .select("id, vorname, nachname")
          .in("id", offenIds);
        offenWithNames = offen.map((u) => {
          const p = (profs as any[])?.find((x) => x.id === u.mitarbeiter_id);
          return {
            id: u.id,
            mitarbeiter_id: u.mitarbeiter_id,
            vorname: p?.vorname ?? "?",
            nachname: p?.nachname ?? "",
          };
        });
      }
      setUnterschriftStats({
        total: list.length,
        done: list.length - offen.length,
        offen: offenWithNames,
      });
    } else {
      setUnterschriftStats({ total: 0, done: 0, offen: [] });
    }
  };

  const assignPartie = async (partieId: string | null) => {
    if (!b) return;
    const { error } = await supabase
      .from("baustellen")
      .update({ partie_id: partieId })
      .eq("id", b.id);
    if (error) {
      toast({ variant: "destructive", title: "Fehler", description: error.message });
    } else {
      toast({ title: partieId ? "Partie zugeordnet" : "Partie entfernt" });
      load();
    }
  };

  const setPflichtUnterweisung = async (
    typ: "" | "werkstatt" | "baustelle" | "fertigteilmontage" | "tagesbaustelle",
  ) => {
    if (!b) return;
    if (!typ) {
      toast({ title: "Pflicht-Unterweisung wird nur entfernt, wenn keine angelegt ist." });
      return;
    }
    // Die Unterweisung hängt an der Baustelle; wer sie bekommt, entscheidet
    // der Tagesplan (Trigger pflicht_unterweisung_zuteilen/nachholen). Eine
    // Partie ist dafür nicht nötig — 55 von 56 Baustellen haben keine.
    //
    // Angelegt wird über die Datenbank-Funktion, damit nicht zweimal
    // dieselbe Unterweisung entsteht: Ist die gewählte Art schon
    // hinterlegt, bleibt es bei der vorhandenen. Wird auf eine andere Art
    // gewechselt, werden die offenen Bestätigungen der alten stillgelegt,
    // damit niemand zweimal unterschreiben muss.
    const { error: evalErr } = await (supabase as any).rpc("unterweisung_setzen", {
      p_baustelle: b.id,
      p_typ: typ,
    });
    if (evalErr) {
      toast({ variant: "destructive", title: "Fehler", description: evalErr.message });
      return;
    }
    toast({
      title: "Unterweisung hinterlegt",
      description:
        "Bitte Vortragenden eintragen und unterschreiben — erst dann geht sie an die Eingeteilten.",
    });
    load();
  };

  useEffect(() => {
    load();
  }, [id]);

  const pflichtEv = evals.find((e) => e.id === b?.pflicht_evaluierung_id) ?? null;

  const gegenId: string | null =(b as any)?.in_ausfuehrung_id ?? (b as any)?.aus_planung_id ?? null;
  useEffect(() => {
    if (!gegenId) {
      setGegenstueck(null);
      return;
    }
    supabase
      .from("baustellen")
      .select("id, kostenstelle, bvh_name")
      .eq("id", gegenId)
      .maybeSingle()
      .then(({ data }) => setGegenstueck((data as any) ?? null));
  }, [gegenId]);

  const updateStatus = async (status: BaustellenStatus) => {
    if (!b) return;
    const { error } = await supabase.from("baustellen").update({ status }).eq("id", b.id);
    if (error) {
      toast({ variant: "destructive", title: "Fehler", description: error.message });
    } else {
      toast({ title: "Status aktualisiert" });
      load();
    }
  };

  const submitTermin = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!b) return;
    const fd = new FormData(e.currentTarget);
    const { error } = await supabase.from("baustellen_termine").insert({
      baustelle_id: b.id,
      termin_datum: fd.get("termin_datum") as string,
      typ: (fd.get("typ") as string) || "meilenstein",
      bezeichnung: (fd.get("bezeichnung") as string) || null,
      notizen: (fd.get("notizen") as string) || null,
    } as any);
    if (error) {
      toast({ variant: "destructive", title: "Fehler", description: error.message });
    } else {
      toast({ title: "Termin angelegt" });
      setTerminDialog(false);
      load();
    }
  };

  const submitKosten = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!b) return;
    const fd = new FormData(e.currentTarget);
    const { data: u } = await supabase.auth.getUser();
    const { error } = await supabase.from("kostenbuchungen").insert({
      baustelle_id: b.id,
      datum: fd.get("datum") as string,
      kostenart: fd.get("kostenart") as string,
      betrag: Number(fd.get("betrag")),
      beschreibung: (fd.get("beschreibung") as string) || null,
      erfasst_von: u.user?.id,
    } as any);
    if (error) {
      toast({ variant: "destructive", title: "Fehler", description: error.message });
    } else {
      toast({ title: "Kostenbuchung erfasst" });
      setKostenDialog(false);
      load();
    }
  };

  const deleteTermin = async (tid: string) => {
    if (!confirm("Termin löschen?")) return;
    await supabase.from("baustellen_termine").delete().eq("id", tid);
    load();
  };

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [deleting, setDeleting] = useState(false);

  const deleteBaustelle = () => {
    if (!b) return;
    setDeleteConfirm("");
    setDeleteOpen(true);
  };

  const confirmDeleteBaustelle = async () => {
    if (deleting) return; // Doppelklick-Schutz
    if (!b) return;
    if (deleteConfirm.trim() !== b.bvh_name) return;
    setDeleting(true);
    const { error } = await supabase.from("baustellen").delete().eq("id", b.id);
    setDeleting(false);
    if (error) {
      toast({ variant: "destructive", title: "Fehler", description: error.message });
      return;
    }
    toast({ title: `Baustelle "${b.bvh_name}" gelöscht` });
    setDeleteOpen(false);
    navigate("/baustellen");
  };

  if (!b) {
    return (
      <div className="text-sm text-muted-foreground">Baustelle wird geladen…</div>
    );
  }

  const sumStunden = stunden.reduce((s, r) => s + r.stunden, 0);
  const sumKosten = kosten.reduce((s, k) => s + Number(k.betrag), 0);

  return (
    <div className="space-y-4">
      {/* Zurück im Verlauf (Baustellen-Liste mit der vorherigen Suche), wenn man aus den
          Baustellen kam; sonst (Deep-Link, über die gemerkte Position aus einem anderen
          Menüpunkt) direkt zur Baustellen-Liste. */}
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          // Nur zurückblättern, wenn man aus den Baustellen kam — sonst (z. B. über
          // die gemerkte Position aus „Pläne“ hergekommen) zur Baustellen-Liste.
          zurueck(navigate, "/baustellen");
        }}
      >
        <ArrowLeft className="h-4 w-4 mr-2" /> Zurück
      </Button>

      <PageHeader
        title={b.bvh_name}
        description={[b.kostenstelle, b.ort, b.bauherr].filter(Boolean).join(" · ")}
        actions={
          !canEditStatus ? <Badge>{STATUS_LABEL[b.status]}</Badge> : undefined
        }
      />

      {/* Planung: Hinweis und Übernahme in die Ausführung */}
      {(b as any).art === "planung" && (
        <Card className="border-primary/40 bg-primary/5">
          <CardContent className="p-3 flex flex-col sm:flex-row gap-3 sm:items-center">
            <PencilRuler className="h-5 w-5 text-primary shrink-0 hidden sm:block" />
            <div className="flex-1 text-sm">
              {(b as any).in_ausfuehrung_id ? (
                <>
                  <strong>Planung — in Ausführung übernommen</strong>
                  {(b as any).in_ausfuehrung_am &&
                    ` am ${new Date((b as any).in_ausfuehrung_am).toLocaleDateString("de-AT")}`}
                  . Stunden und Kosten der Planung bleiben hier, Unterlagen liegen bei der Baustelle.
                </>
              ) : (
                <>
                  <strong>Planung</strong> — Stunden und Kosten laufen auf dieser Kostenstelle. Wird
                  daraus ein Auftrag, mit „In Ausführung übernehmen“ die Baustelle anlegen.
                </>
              )}
            </div>
            {(b as any).in_ausfuehrung_id ? (
              <Button
                variant="outline"
                className="h-11 sm:h-10"
                onClick={() => navigate(`/baustellen/${(b as any).in_ausfuehrung_id}`)}
              >
                <ArrowRight className="h-4 w-4 mr-1.5" /> Zur Baustelle {gegenstueck?.kostenstelle ?? ""}
              </Button>
            ) : (
              canCreateBaustelle && (
                <Button className="h-11 sm:h-10" onClick={() => setUebernahmeOffen(true)}>
                  <ArrowRight className="h-4 w-4 mr-1.5" /> In Ausführung übernehmen
                </Button>
              )
            )}
          </CardContent>
        </Card>
      )}
      {(b as any).aus_planung_id && (
        <div className="text-xs text-muted-foreground">
          Hervorgegangen aus der Planung{" "}
          <button
            type="button"
            className="text-primary hover:underline font-medium"
            onClick={() => navigate(`/baustellen/${(b as any).aus_planung_id}`)}
          >
            {gegenstueck?.kostenstelle ?? "ansehen"}
          </button>{" "}
          — deren Stunden und Kosten bleiben dort.
        </div>
      )}

      {/* Toolbar — Status / Bearbeiten / Löschen jeweils nach Permission */}
      {(canEditStatus || canEdit || canDelete) && (
        <Card>
          <CardContent className="p-3 flex flex-col sm:flex-row gap-2 sm:items-center">
            {canEditStatus && (
              <div className="flex items-center gap-2 sm:flex-1">
                <Label className="text-xs uppercase tracking-wide text-muted-foreground shrink-0">
                  Status
                </Label>
                <select
                  value={b.status}
                  onChange={(e) => updateStatus(e.target.value as BaustellenStatus)}
                  className="h-11 sm:h-10 px-3 rounded-md border bg-background text-sm font-medium flex-1 sm:flex-none sm:min-w-[180px]"
                  aria-label="Status ändern"
                >
                  {Object.entries(STATUS_LABEL).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="grid sm:flex gap-2 sm:ml-auto">
              {(b as any).onedrive_url && (
                <Button asChild variant="outline" className="h-11 sm:h-10">
                  <a href={(b as any).onedrive_url} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="h-4 w-4 mr-1.5" /> OneDrive-Ordner
                  </a>
                </Button>
              )}
              {canEdit && (
                <Button
                  variant="outline"
                  onClick={() => setEditDialog(true)}
                  className="h-11 sm:h-10"
                >
                  <Pencil className="h-4 w-4 mr-1.5" /> Bearbeiten
                </Button>
              )}
              {canDelete && (
                <Button
                  variant="outline"
                  onClick={deleteBaustelle}
                  className="h-11 sm:h-10 border-destructive/40 text-destructive hover:bg-destructive hover:text-destructive-foreground"
                  title="Endgültig löschen (nur Geschäftsführung)"
                >
                  <Trash2 className="h-4 w-4 mr-1.5" /> Löschen
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      <div
        className={`grid gap-2 sm:gap-3 ${
          isAdmin ? "grid-cols-2 lg:grid-cols-4" : "grid-cols-2"
        }`}
      >
        <Card>
          <CardContent className="p-3">
            <div className="text-xs text-muted-foreground">Zeitraum</div>
            <div className="text-sm font-semibold">
              {b.start_datum && new Date(b.start_datum).toLocaleDateString("de-AT")} →{" "}
              {b.end_datum ? new Date(b.end_datum).toLocaleDateString("de-AT") : "offen"}
            </div>
          </CardContent>
        </Card>
        {isAdmin && (
          <>
            <Card>
              <CardContent className="p-3">
                <div className="text-xs text-muted-foreground">Stunden gesamt</div>
                <div className="text-sm font-semibold">{sumStunden.toFixed(1)} h</div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-3">
                <div className="text-xs text-muted-foreground">Kosten</div>
                <div className="text-sm font-semibold">€ {sumKosten.toFixed(2)}</div>
              </CardContent>
            </Card>
          </>
        )}
        <Card>
          <CardContent className="p-3">
            <div className="text-xs text-muted-foreground">Auftragssumme</div>
            <div className="text-sm font-semibold">
              {b.auftragssumme ? `€ ${Number(b.auftragssumme).toFixed(2)}` : "—"}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Section-Cards (mobile-optimiert): große Touch-Ziele statt Tab-Pills */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 sm:gap-3">
        {[
          { value: "dokumente", label: "Dokumente", icon: FileText, count: null, color: "#dc2626", show: true },
          { value: "team", label: "Team", icon: Users, count: team.length, color: partie?.farbcode ?? "#3b82f6", show: true },
          { value: "termine", label: "Termine", icon: CalendarDays, count: termine.length, color: "#f59e0b", show: true },
          { value: "stunden", label: "Stunden", icon: Clock, count: stunden.length, color: "#10b981", show: isAdmin },
          { value: "kosten", label: "Kosten", icon: Banknote, count: kosten.length, color: "#8b5cf6", show: isAdmin },
          { value: "eval", label: "Unterweisung", icon: ShieldCheck, count: evals.length, color: "#84cc16", show: true },
          { value: "info", label: "Stammdaten", icon: Building2, count: null, color: "#6b7280", show: true },
        ].filter((s) => s.show).map((s) => {
          const active = activeTab === s.value;
          return (
            <button
              key={s.value}
              onClick={() => setActiveTab(s.value)}
              className={`text-left rounded-lg border-2 p-3 sm:p-4 transition-all ${
                active
                  ? "border-primary bg-primary/5 shadow-sm"
                  : "border-border bg-card hover:border-primary/40 hover:shadow-sm"
              }`}
            >
              <div className="flex items-start gap-2">
                <div
                  className="h-9 w-9 sm:h-10 sm:w-10 rounded-md flex items-center justify-center shrink-0"
                  style={{ background: `${s.color}1a`, color: s.color }}
                >
                  <s.icon className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-sm sm:text-base leading-tight">
                    {s.label}
                  </div>
                  {s.count != null && (
                    <div className="text-[11px] text-muted-foreground tabular-nums">
                      {s.count} Eintrag{s.count === 1 ? "" : "e"}
                    </div>
                  )}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="hidden">
          <TabsTrigger value="dokumente" />
          <TabsTrigger value="team" />
          <TabsTrigger value="termine" />
          <TabsTrigger value="stunden" />
          <TabsTrigger value="kosten" />
          <TabsTrigger value="eval" />
          <TabsTrigger value="info" />
        </TabsList>

        <TabsContent value="info">
          <Card>
            <CardContent className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
              <Info label="BVH" value={b.bvh_name} />
              <Info label="Kostenstelle" value={b.kostenstelle} />
              <Info label="Bauherr" value={b.bauherr} />
              <Info label="Bauherr-Adresse" value={b.bauherr_adresse} />
              <Info label="Baustellen-Adresse" value={b.baustellen_adresse} />
              <Info label="PLZ/Ort" value={[b.plz, b.ort].filter(Boolean).join(" ")} />
              <Info label="Start" value={b.start_datum} />
              <Info label="Ende" value={b.end_datum} />
              <Info label="Anzahl Mitarbeiter" value={b.anzahl_mitarbeiter?.toString()} />
              <Info label="Art der Bauarbeiten" value={b.art_bauarbeiten} />
              <Info label="Dacheindeckung" value={b.dacheindeckung} />
              <Info label="Farben/Grundierung" value={b.farben_grundierung} />
              <Info
                label="Auftragssumme"
                value={b.auftragssumme ? `€ ${Number(b.auftragssumme).toFixed(2)}` : null}
              />
              <Info label="Notizen" value={b.notizen} className="md:col-span-2" />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="team">
          <div className="space-y-3">
            {/* SharePoint: Ordner der Baustelle, Abgleich nur lesend */}
            <SharePointOrdnerCard
              baustelleId={b.id}
              kostenstelle={b.kostenstelle}
              bvhName={b.bvh_name}
              darfAendern={canEdit}
            />
            {/* Zusätzlicher Link von Hand — bleibt für Sonderfälle */}
            {(b as any).onedrive_url && (
              <Card>
                <CardContent className="p-3 space-y-2">
                  <div className="text-[10px] uppercase tracking-wide font-semibold text-muted-foreground">
                    OneDrive-Ordner
                  </div>
                  {canEdit ? (
                    <div className="flex gap-2">
                      <Input
                        key={(b as any).onedrive_url ?? ""}
                        defaultValue={(b as any).onedrive_url ?? ""}
                        placeholder="https://… (Link zum Baustellenordner in OneDrive)"
                        className="h-10 text-sm"
                        onBlur={async (e) => {
                          const v = e.target.value.trim() || null;
                          if (v === ((b as any).onedrive_url ?? null)) return;
                          if (v && !/^https?:\/\//i.test(v)) {
                            toast({ variant: "destructive", title: "Kein gültiger Link", description: "Der Link muss mit https:// beginnen." });
                            return;
                          }
                          const { error } = await supabase.from("baustellen").update({ onedrive_url: v } as any).eq("id", b.id);
                          if (error) toast({ variant: "destructive", title: "Nicht gespeichert", description: error.message });
                          else { toast({ title: v ? "OneDrive-Link gespeichert" : "OneDrive-Link entfernt" }); load(); }
                        }}
                      />
                    </div>
                  ) : (
                    <a href={(b as any).onedrive_url} target="_blank" rel="noopener noreferrer" className="text-sm text-primary hover:underline break-all">
                      {(b as any).onedrive_url}
                    </a>
                  )}
                  <p className="text-[11px] text-muted-foreground">
                    Öffnet den Ordner in OneDrive. Die Unterlagen in der App (Pläne, Berichte, Unterweisung, LV) bleiben davon getrennt.
                  </p>
                </CardContent>
              </Card>
            )}
            {/* Partie-Zuordnung */}
            {canEditPartie && (
              <Card>
                <CardContent className="p-3 space-y-2">
                  <div className="text-[10px] uppercase tracking-wide font-semibold text-muted-foreground">
                    Partie-Zuordnung
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      onClick={() => assignPartie(null)}
                      className={`px-2.5 py-1.5 rounded-full text-xs font-medium border ${
                        !b.partie_id ? "bg-muted" : "bg-background hover:bg-muted"
                      }`}
                    >
                      — keine —
                    </button>
                    {allPartien.map((p) => {
                      const active = p.id === b.partie_id;
                      return (
                        <button
                          key={p.id}
                          onClick={() => assignPartie(p.id)}
                          className={`px-2.5 py-1.5 rounded-full text-xs font-medium border flex items-center gap-1.5 ${
                            active ? "text-white border-transparent" : "bg-background hover:bg-muted"
                          }`}
                          style={active ? { background: p.farbcode } : undefined}
                        >
                          <span
                            className="h-2.5 w-2.5 rounded-full"
                            style={{ background: p.farbcode }}
                          />
                          {p.name}
                        </button>
                      );
                    })}
                  </div>
                </CardContent>
              </Card>
            )}

            {!partie ? (
              <Card>
                <CardContent className="p-6 text-center space-y-2">
                  <Users className="h-8 w-8 mx-auto text-muted-foreground opacity-50" />
                  <div className="text-sm">
                    Dieser Baustelle ist noch keine Partie zugeordnet.
                  </div>
                </CardContent>
              </Card>
            ) : (
              <>
              <Card>
                <CardContent className="p-4 flex items-center gap-3">
                  <div
                    className="h-12 w-12 rounded-md flex items-center justify-center text-white shrink-0"
                    style={{ background: partie.farbcode }}
                  >
                    <Users className="h-6 w-6" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                      Zugeordnete Partie
                    </div>
                    <div className="font-bold text-base">{partie.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {team.length} Mitarbeiter
                    </div>
                  </div>
                </CardContent>
              </Card>

              <div className="space-y-1.5">
                {team.map((m) => (
                  <Card key={m.id}>
                    <CardContent className="p-3 flex items-center gap-3">
                      <div
                        className="h-9 w-9 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0"
                        style={{ background: partie.farbcode }}
                      >
                        {m.vorname[0]}
                        {m.nachname[0]}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="font-medium text-sm">
                          {m.vorname} {m.nachname}
                          {m.id === partie.partieleiter_id && (
                            <Badge variant="outline" className="ml-1.5 text-[10px]">
                              Partieleiter
                            </Badge>
                          )}
                          {m.kran_berechtigung && (
                            <Badge variant="outline" className="ml-1 text-[10px]">
                              Kran
                            </Badge>
                          )}
                        </div>
                        <div className="text-xs text-muted-foreground truncate">
                          {[m.qualifikation, m.telefon].filter(Boolean).join(" · ")}
                        </div>
                      </div>
                      {m.telefon && (
                        <a
                          href={`tel:${m.telefon}`}
                          className="text-primary text-xs hover:underline shrink-0"
                        >
                          {m.telefon}
                        </a>
                      )}
                    </CardContent>
                  </Card>
                ))}
                {team.length === 0 && (
                  <Card>
                    <CardContent className="p-6 text-center text-sm text-muted-foreground">
                      Diese Partie hat noch keine Mitarbeiter.
                    </CardContent>
                  </Card>
                )}
              </div>
              </>
            )}
          </div>
        </TabsContent>

        <TabsContent value="termine">
          <div className="flex justify-end mb-2">
            {isAdmin && (
              <Button onClick={() => setTerminDialog(true)} size="sm">
                <Plus className="h-4 w-4 mr-2" /> Termin
              </Button>
            )}
          </div>
          <div className="space-y-2">
            {termine.map((t) => (
              <Card key={t.id}>
                <CardContent className="p-3 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium">
                      {new Date(t.termin_datum).toLocaleDateString("de-AT")} ·{" "}
                      <Badge variant="outline" className="capitalize">
                        {t.typ}
                      </Badge>
                    </div>
                    <div className="text-sm">{t.bezeichnung}</div>
                    {t.notizen && (
                      <div className="text-xs text-muted-foreground">{t.notizen}</div>
                    )}
                  </div>
                  {isAdmin && (
                    <Button variant="ghost" size="icon" onClick={() => deleteTermin(t.id)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </CardContent>
              </Card>
            ))}
            {termine.length === 0 && (
              <Card>
                <CardContent className="p-6 text-center text-sm text-muted-foreground">
                  Keine Termine.
                </CardContent>
              </Card>
            )}
          </div>
        </TabsContent>

        <TabsContent value="dokumente">
          <BaustelleDokumente baustelleId={b.id} />
        </TabsContent>

        {isAdmin && <TabsContent value="kosten">
          <div className="flex justify-end mb-2">
            {isAdmin && (
              <Button onClick={() => setKostenDialog(true)} size="sm">
                <Plus className="h-4 w-4 mr-2" /> Kostenbuchung
              </Button>
            )}
          </div>
          <div className="space-y-2">
            {kosten.map((k) => (
              <Card key={k.id}>
                <CardContent className="p-3 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-sm">
                      {k.kostenart}
                      <span className="text-muted-foreground"> · {new Date(k.datum).toLocaleDateString("de-AT")}</span>
                    </div>
                    {k.beschreibung && (
                      <div className="text-xs text-muted-foreground">{k.beschreibung}</div>
                    )}
                  </div>
                  <div className="font-bold">€ {Number(k.betrag).toFixed(2)}</div>
                </CardContent>
              </Card>
            ))}
            {kosten.length === 0 && (
              <Card>
                <CardContent className="p-6 text-center text-sm text-muted-foreground">
                  Keine Kostenbuchungen.
                </CardContent>
              </Card>
            )}
          </div>
        </TabsContent>}

        {isAdmin && <TabsContent value="stunden">
          <Card>
            <CardContent className="p-0 overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/60">
                  <tr>
                    <th className="text-left p-2">Datum</th>
                    <th className="text-left p-2">Mitarbeiter</th>
                    <th className="text-left p-2">Stunden</th>
                    <th className="text-left p-2">Status</th>
                    <th className="text-left p-2">Tätigkeit</th>
                  </tr>
                </thead>
                <tbody>
                  {stunden.slice(0, 200).map((s) => (
                    <tr key={s.id} className="border-b">
                      <td className="p-2 whitespace-nowrap">{s.datum ? new Date(s.datum + "T00:00:00").toLocaleDateString("de-AT") : "—"}</td>
                      <td className="p-2">{s.wer}</td>
                      <td className="p-2 tabular-nums">{s.stunden.toFixed(1)} h</td>
                      <td className="p-2"><Badge variant="outline">{s.status}</Badge></td>
                      <td className="p-2">
                        {s.taetigkeit}
                        {s.ausWerk && (
                          <Badge variant="outline" className="ml-1.5 text-[10px]">Werk</Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {stunden.length > 200 && (
                <div className="p-2 text-center text-xs text-muted-foreground">
                  Die neuesten 200 von {stunden.length} Einträgen — die Summe oben zählt alle.
                </div>
              )}
              {stunden.length === 0 && (
                <div className="p-6 text-center text-sm text-muted-foreground">Noch keine Stunden gebucht.</div>
              )}
            </CardContent>
          </Card>
        </TabsContent>}

        <TabsContent value="eval" className="space-y-3">
          {/* Pflicht-Unterweisung: hängt an der Baustelle, Zuteilung folgt dem Tagesplan */}
          {(isAdmin || hasPermission("evaluierungen.edit")) && (
            <Card className={b.pflicht_evaluierung_id ? "" : "border-amber-300"}>
              <CardContent className="p-3 space-y-2">
                <div className="text-[10px] uppercase tracking-wide font-semibold text-muted-foreground">
                  Unterweisung dieser Baustelle
                </div>
                {b.pflicht_evaluierung_id && pflichtEv && !pflichtEv.freigegeben_am ? (
                  <EvaluierungFreigabe ev={pflichtEv} onFertig={load} />
                ) : b.pflicht_evaluierung_id ? (
                  <div className="space-y-3">
                    {pflichtEv && <EvaluierungFreigabe ev={pflichtEv} onFertig={load} />}
                    <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded p-2">
                      Hinterlegt. Wer über den Tagesplan hierher eingeteilt wird, bekommt sie
                      automatisch — fällig am Einsatztag um 08:00, Nachzügler 30 Minuten nach
                      Zuteilung. Ab dann sperrt die App, und Bauleiter und Polier bekommen eine SMS.
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" className="h-10" onClick={() => setTabletOffen(true)}>
                        Am Tablet unterschreiben lassen
                      </Button>
                      {/* Fertig unterschriebene Unterweisung als ein Dokument
                          (Wunsch N. Gwenger 29.09.) */}
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-10"
                        disabled={pdfLaedt === b.pflicht_evaluierung_id}
                        onClick={() => nachweisPdf(b.pflicht_evaluierung_id!)}
                      >
                        {pdfLaedt === b.pflicht_evaluierung_id ? (
                          <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                        ) : (
                          <Download className="h-4 w-4 mr-1.5" />
                        )}
                        Nachweis als PDF
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-10"
                        onClick={() => navigate("/evaluierung?baustelle=" + b.id)}
                      >
                        Inhalt bearbeiten / Ergänzung anlegen
                      </Button>
                    </div>
                    <UnterweisungNachweis
                      evaluierungId={b.pflicht_evaluierung_id}
                      refreshKey={nachweisKey}
                      darfAendern
                    />
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">
                      Noch keine Unterweisung hinterlegt. Ohne sie bekommt niemand eine
                      Aufforderung, und die Tagesplanung warnt beim Freigeben.
                    </div>
                    <div className="text-xs text-muted-foreground">Art der Baustelle wählen:</div>
                    <div className="flex flex-wrap gap-1.5">
                      {(
                        [
                          ["tagesbaustelle", "Baustelle (SiGe-Dokument)"],
                          ["fertigteilmontage", "Fertigteilmontage"],
                          ["werkstatt", "Werkstatt"],
                        ] as const
                      ).map(([typ, label]) => (
                        <button
                          key={typ}
                          onClick={() => setPflichtUnterweisung(typ)}
                          className="px-3 h-10 rounded-full text-sm font-medium border bg-background hover:bg-muted"
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          )}
          <Card>
            <CardContent className="p-3 space-y-2">
              <Button onClick={() => navigate("/evaluierung?baustelle=" + b.id)} size="sm" variant="outline">
                <Plus className="h-4 w-4 mr-2" /> Neue Evaluierung
              </Button>
              {evals.map((e) => (
                <div key={e.id} className="flex items-center justify-between border-b py-2 text-sm">
                  <div>
                    {new Date(e.datum).toLocaleDateString("de-AT")} ·{" "}
                    <Badge variant="outline">{unterweisungLabel(e.typ as any) || e.typ}</Badge>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant={e.abgeschlossen ? "default" : "outline"}>
                      {e.abgeschlossen ? "Abgeschlossen" : "Offen"}
                    </Badge>
                    <button
                      type="button"
                      onClick={() => nachweisPdf(e.id)}
                      disabled={pdfLaedt === e.id}
                      className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted"
                      title="Nachweis mit allen Unterschriften als PDF"
                    >
                      {pdfLaedt === e.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Download className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>
              ))}
              {evals.length === 0 && (
                <div className="p-6 text-center text-sm text-muted-foreground">Noch keine Evaluierungen.</div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {b.pflicht_evaluierung_id && (
        <UnterweisungTablet
          open={tabletOffen}
          onClose={() => {
            setTabletOffen(false);
            setNachweisKey((k) => k + 1);
            load();
          }}
          baustelleId={b.id}
          baustelleName={b.bvh_name}
          kostenstelle={b.kostenstelle}
          evaluierungId={b.pflicht_evaluierung_id}
        />
      )}

      {/* Termin Dialog */}
      <Dialog open={terminDialog} onOpenChange={setTerminDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Termin / Meilenstein</DialogTitle>
          </DialogHeader>
          <form onSubmit={submitTermin} className="space-y-3">
            <div className="space-y-1.5">
              <Label>Datum *</Label>
              <Input name="termin_datum" type="date" required />
            </div>
            <div className="space-y-1.5">
              <Label>Typ</Label>
              <select name="typ" className="w-full h-10 rounded-md border bg-background px-3 text-sm">
                <option value="meilenstein">Meilenstein</option>
                <option value="kran">Kran-Termin</option>
                <option value="material">Material-Lieferung</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <Label>Bezeichnung</Label>
              <Input name="bezeichnung" />
            </div>
            <div className="space-y-1.5">
              <Label>Notizen</Label>
              <Textarea name="notizen" />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setTerminDialog(false)}>
                Abbrechen
              </Button>
              <Button type="submit">Anlegen</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Kosten Dialog */}
      <Dialog open={kostenDialog} onOpenChange={setKostenDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Kostenbuchung</DialogTitle>
          </DialogHeader>
          <form onSubmit={submitKosten} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Datum *</Label>
                <Input name="datum" type="date" required defaultValue={localIso()} />
              </div>
              <div className="space-y-1.5">
                <Label>Kostenart *</Label>
                <Input name="kostenart" required placeholder="Material / Subunternehmer / ..." />
              </div>
              <div className="space-y-1.5">
                <Label>Betrag (EUR) *</Label>
                <Input name="betrag" type="number" step="0.01" required />
              </div>
              <div className="col-span-2 space-y-1.5">
                <Label>Beschreibung</Label>
                <Textarea name="beschreibung" />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setKostenDialog(false)}>
                Abbrechen
              </Button>
              <Button type="submit">Speichern</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Bearbeiten-Dialog: gesamte Baustellen-Stammdaten editieren */}
      <Dialog open={editDialog} onOpenChange={setEditDialog}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{(b as any).art === "planung" ? "Planung bearbeiten" : "Baustelle bearbeiten"}</DialogTitle>
          </DialogHeader>
          <BaustellenmeldungForm
            initial={b}
            onCancel={() => setEditDialog(false)}
            onSaved={() => {
              setEditDialog(false);
              load();
            }}
          />
        </DialogContent>
      </Dialog>

      {/* Planung → Ausführung */}
      <Dialog open={uebernahmeOffen} onOpenChange={setUebernahmeOffen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>In Ausführung übernehmen</DialogTitle>
          </DialogHeader>
          {uebernahmeOffen && (
            <BaustellenmeldungForm
              initial={b}
              modus="uebernahme"
              onCancel={() => setUebernahmeOffen(false)}
              onSaved={(neueId, info) => {
                setUebernahmeOffen(false);
                if (info?.evaluierungUnterschreiben) {
                  setActiveTab("eval");
                  navigate(`/baustellen/${neueId}?tab=eval`);
                } else navigate(`/baustellen/${neueId}`);
              }}
            />
          )}
        </DialogContent>
      </Dialog>

      {/* Endgültig-Löschen-Dialog mit Eingabefeld */}
      <Dialog open={deleteOpen} onOpenChange={(o) => !o && setDeleteOpen(false)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="h-5 w-5" />
              Baustelle endgültig löschen
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="rounded-md border-2 border-destructive/40 bg-destructive/5 p-3 text-sm space-y-2">
              <div>
                <strong>{b.bvh_name}</strong>
                {b.kostenstelle && (
                  <span className="text-muted-foreground"> · {b.kostenstelle}</span>
                )}
              </div>
              <div className="text-xs">
                Beim Bestätigen werden <strong>unwiderruflich</strong> gelöscht:
              </div>
              <ul className="text-xs list-disc list-inside space-y-0.5">
                <li>Alle Stundenbuchungen auf dieser Baustelle</li>
                <li>Alle Termine, Dokumente, Kosten</li>
                <li>Alle Einteilungen &amp; Evaluierungen</li>
              </ul>
            </div>
            <div>
              <Label htmlFor="bs-del-confirm" className="text-sm">
                Tippe zur Bestätigung den BVH-Namen ein:
              </Label>
              <div className="mt-1 mb-1.5">
                <code className="inline-block rounded bg-muted px-2 py-1 text-base font-bold break-all">
                  {b.bvh_name}
                </code>
              </div>
              <Input
                id="bs-del-confirm"
                autoFocus
                autoComplete="off"
                value={deleteConfirm}
                onChange={(e) => setDeleteConfirm(e.target.value)}
                placeholder="Name hier eintippen"
                className={`h-11 ${
                  deleteConfirm && deleteConfirm.trim() !== b.bvh_name
                    ? "border-destructive focus-visible:ring-destructive"
                    : ""
                }`}
              />
              {deleteConfirm && deleteConfirm.trim() !== b.bvh_name && (
                <div className="text-xs text-destructive mt-1">
                  Eingabe stimmt nicht mit „{b.bvh_name}" überein.
                </div>
              )}
            </div>
          </div>
          <DialogFooter className="mt-2 gap-2 sm:gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setDeleteOpen(false)}
              disabled={deleting}
            >
              Abbrechen
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleteConfirm.trim() !== b.bvh_name || deleting}
              onClick={confirmDeleteBaustelle}
            >
              <Trash2 className="h-4 w-4 mr-1.5" />
              {deleting ? "Lösche…" : "Endgültig löschen"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Info({ label, value, className }: { label: string; value: any; className?: string }) {
  return (
    <div className={className}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-medium">{value || "—"}</div>
    </div>
  );
}
