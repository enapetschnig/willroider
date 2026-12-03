import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { suchParameterSetzen } from "@/lib/menuGedaechtnis";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { heicDateiAlsJpg } from "@/lib/heic";
import {
  Camera,
  Upload,
  FileText,
  Image as ImageIcon,
  Trash2,
  FolderOpen,
  Folder,
  FolderPlus,
  File as FileIcon,
  ArrowLeft,
  ChevronRight,
  Home,
  Mail,
  Pencil,
  FolderInput,
  Eye,
  X,
  CheckSquare,
  LayoutGrid,
  List as ListIcon,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  MailCheck,
  MailWarning,
  Cloud,
  Download,
  type LucideIcon,
} from "lucide-react";
import { DocViewerDialog, type DocViewerItem } from "@/components/dokumente/DocViewerDialog";
import { DocSendDialog, type DocSendItem } from "@/components/dokumente/DocSendDialog";
import { Thumbnail } from "@/components/dokumente/Thumbnail";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Checkbox } from "@/components/ui/checkbox";
import type { Database } from "@/integrations/supabase/types";
import { useAuth } from "@/contexts/AuthContext";
import {
  BAUSTELLEN_ORDNER,
  DEFAULT_VISIBILITY,
  type OrdnerKey,
  type Visibility,
} from "@/lib/baustellenOrdner";
import {
  MAX_UPLOAD_BYTES,
  sanitizeStorageName,
  joinSubpath,
  sanitizeFolderName,
  getDirectSubfolders,
  readDropFiles,
} from "@/lib/uploadHelpers";
import {
  SP_PREFIX,
  istSharePointId,
  ladeSharePointDateien,
  ladeSharePointUnterordner,
  sharePointDateiUrl,
  sharePointHochladenAnstossen,
  dateiHerunterladen,
  type SharePointUnterordner,
} from "@/lib/sharepoint";
import { ordnerKlasse, pfadKlasse, speicherPfadTeil } from "@/lib/ordnerKlasse";
import { planFaehig, planViewer, usePlanViewer, type PlanTab } from "@/lib/plan/planTabs";
import { offlineSpeichern } from "@/lib/plan/planQuelle";

// Einheitliche, dezente Folder-Farbe (Windows-Yellow)
const FOLDER_COLOR = "#eab308";

type Dokument = Database["public"]["Tables"]["dokumente"]["Row"];

/** Letzter Mailversand eines Dokuments — Quelle: Tabelle dokument_versand. */
type VersandInfo = { am: string; an: string; anzahl: number };

/** Stichtag: ab wann wird der Versand protokolliert. Ältere Dokumente
 *  können nicht als „nicht versendet" gelten — dafür fehlen die Daten. */
const VERSAND_AB = "2026-07-22";
type OrdnerMarker = Database["public"]["Tables"]["dokument_ordner"]["Row"];

// Wrapper für Icon-Auswahl analog zu vorher (alle FileText außer Fotos)
// „00-Baustelle" gibt es nur in SharePoint (neue Struktur) — bei Baustellen
// ohne verknüpften Ordner kein leerer App-Ordner dafür.
const FOLDERS = BAUSTELLEN_ORDNER.filter((o) => o.key !== "00-baustelle").map((o) => ({
  ...o,
  icon: o.key === "fotos" ? ImageIcon : o.key === "92-sonstiges" ? FolderOpen : FileText,
  /** Klasse = Ordnerart für Rechte/Farben. Bei App-Ordnern der Schlüssel selbst. */
  klasse: o.key as OrdnerKey,
}));

/**
 * Oberster Ordner in der Ansicht. Bei Baustellen ohne SharePoint-Ordner
 * einer der festen App-Schlüssel („91-plaene"); bei verknüpften Baustellen
 * der ECHTE SharePoint-Ordner als „sp:<Name>" — die App zeigt seit dem
 * 21.09.2026 den Baum so, wie er in SharePoint liegt (Wunsch E. Winkler).
 * „sp:" ohne Namen = Dateien direkt im Baustellenordner.
 */
type FolderKey = string;
type FolderDef = { key: FolderKey; label: string; klasse: OrdnerKey; color: string; icon: LucideIcon };
const SP_ROOT_KEY = "sp:";
const spKey = (top: string) => `${SP_PREFIX}${top}`;
const spTopName = (key: FolderKey) => (key.startsWith(SP_PREFIX) ? key.slice(SP_PREFIX.length) : null);

function isImage(mimetype?: string | null) {
  return !!mimetype && mimetype.startsWith("image/");
}
function isPdf(mimetype?: string | null) {
  return !!mimetype && mimetype === "application/pdf";
}

export function BaustelleDokumente({ baustelleId }: { baustelleId: string }) {
  const { toast } = useToast();
  const { role, rolleSchluessel, profile } = useAuth();
  const navigate = useNavigate();
  const [docs, setDocs] = useState<Dokument[]>([]);
  /** dokument_id → letzter Versand (für „schon verschickt?"). */
  const [versand, setVersand] = useState<Map<string, VersandInfo>>(new Map());
  const [folderMarkers, setFolderMarkers] = useState<OrdnerMarker[]>([]);
  /** Baustelle hat einen SharePoint-Ordner → echter Baum statt App-Ordner. */
  const [verknuepft, setVerknuepft] = useState(false);
  const [spOrdner, setSpOrdner] = useState<SharePointUnterordner[]>([]);
  /** Zusätzliche oberste Ordner aus Dateien/Markern (falls der Ordner-Spiegel hinterherhinkt). */
  const [spTopsExtra, setSpTopsExtra] = useState<string[]>([]);
  const [hatWurzelDateien, setHatWurzelDateien] = useState(false);
  /** Unterpfad für den nächsten Upload, wenn er nicht der aktuelle ist (Foto-Kachel). */
  const [uploadSub, setUploadSub] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** Name der Baustelle — für die Tabs im Plan-Viewer und die Offline-Liste. */
  const [baustelleName, setBaustelleName] = useState<string | null>(null);
  const planZustand = usePlanViewer();
  const [offlineLaeuft, setOfflineLaeuft] = useState<{ fertig: number; gesamt: number } | null>(null);
  // "root" = Top-Level-Übersicht (alle 14 Ordner). Sonst = im Ordner drin.
  // ?ordner=91-plaene (aus „Mein Tag") öffnet den Ordner direkt
  // ?dok=…&pfad=… = zuletzt offener Ordner (die Seitenleiste merkt sich die Adresse, E. Winkler 18.11.)
  const [currentFolder, setCurrentFolder] = useState<"root" | FolderKey>(() => {
    const q = new URLSearchParams(window.location.search);
    const dok = q.get("dok");
    if (dok) return dok as FolderKey;
    const o = q.get("ordner");
    return o && BAUSTELLEN_ORDNER.some((f) => f.key === o) ? (o as FolderKey) : "root";
  });
  /** Tiefer Link (?ordner=91-plaene) bei verknüpfter Baustelle: nach dem Laden auf den echten Ordner umbiegen. */
  const deepLinkRef = useRef<string | null>(new URLSearchParams(window.location.search).get("ordner"));
  const [currentSubpath, setCurrentSubpath] = useState<string>(""); // Unterordner-Pfad
  const [uploadFolder, setUploadFolder] = useState<FolderKey>("fotos");
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [viewerItem, setViewerItem] = useState<DocViewerItem | null>(null);
  /** Welche Datei gerade groß offen ist — für Weiterblättern durch die Fotos des Ordners. */
  const [viewerDocId, setViewerDocId] = useState<string | null>(null);
  const viewerAnfrage = useRef(0);
  const [sendItems, setSendItems] = useState<DocSendItem[] | null>(null);
  const [visibility, setVisibility] = useState<Visibility>(DEFAULT_VISIBILITY);
  const [dragOver, setDragOver] = useState(false);
  /** IDs aktuell selektierter Dateien (Multi-Select à la Windows). */
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  /** Datei wird gerade umbenannt — bekommt Inline-Input statt Klick. */
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  /** Dateien zum Verschieben — öffnet einen Ordner-Picker. */
  const [moveItems, setMoveItems] = useState<Dokument[] | null>(null);
  /** Anzeige-Modus & Sortierung — Windows-Explorer-Stil. */
  type ViewMode = "tiles" | "list";
  type SortKey = "date" | "name" | "size" | "type";
  type SortDir = "asc" | "desc";
  const [viewMode, setViewMode] = useState<ViewMode>(
    () => (localStorage.getItem("willroider:dokViewMode") as ViewMode) || "tiles",
  );
  const [sortBy, setSortBy] = useState<SortKey>(
    () => (localStorage.getItem("willroider:dokSortBy") as SortKey) || "date",
  );
  const [sortDir, setSortDir] = useState<SortDir>(
    () => (localStorage.getItem("willroider:dokSortDir") as SortDir) || "desc",
  );
  useEffect(() => {
    localStorage.setItem("willroider:dokViewMode", viewMode);
  }, [viewMode]);
  useEffect(() => {
    localStorage.setItem("willroider:dokSortBy", sortBy);
  }, [sortBy]);
  useEffect(() => {
    localStorage.setItem("willroider:dokSortDir", sortDir);
  }, [sortDir]);
  const [uploading, setUploading] = useState<{
    name: string;
    idx: number;
    total: number;
  } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);

  // Sichtbare Ordner: Ausnahme je Person (profiles.ordner_sichtbar) schlägt
  // den Rollenstandard. Die Datenbank prüft dasselbe (darf_ordner_sehen) —
  // hier geht es nur um die Anzeige.
  /** Alle obersten Ordner dieser Baustelle — echt (SharePoint) oder fest (App). */
  const alleFolders = useMemo<FolderDef[]>(() => {
    if (!verknuepft) return FOLDERS as FolderDef[];
    const namen = new Map<string, string>(); // name → klasse
    spOrdner.filter((o) => o.tiefe === 1).forEach((o) => namen.set(o.name, o.ordner));
    spTopsExtra.forEach((n) => { if (!namen.has(n)) namen.set(n, ordnerKlasse(n)); });
    const collator = new Intl.Collator("de-AT", { numeric: true, sensitivity: "base" });
    const liste: FolderDef[] = [...namen.entries()]
      .sort((a, b) => collator.compare(a[0], b[0]))
      .map(([name, klasse]) => {
        const def = BAUSTELLEN_ORDNER.find((o) => o.key === klasse);
        return {
          key: spKey(name),
          label: name,
          klasse: klasse as OrdnerKey,
          color: def?.color ?? "#6b7280",
          icon: klasse === "fotos" ? ImageIcon : FileText,
        };
      });
    if (hatWurzelDateien) {
      liste.push({ key: SP_ROOT_KEY, label: "Direkt im Baustellenordner", klasse: "92-sonstiges", color: "#6b7280", icon: FolderOpen });
    }
    return liste;
  }, [verknuepft, spOrdner, spTopsExtra, hatWurzelDateien]);

  const visibleFolders = useMemo(() => {
    // Wie in der DB (sichtbare_ordner): je Rollen-Schlüssel, auch eigene Rollen (Werkleiter).
    const r = rolleSchluessel ?? role ?? "mitarbeiter";
    const eigene = (profile as any)?.ordner_sichtbar as string[] | null | undefined;
    const allowed = eigene ?? visibility[r] ?? DEFAULT_VISIBILITY[r] ?? DEFAULT_VISIBILITY.mitarbeiter;
    const allowedSet = new Set(allowed);
    const istPruefer = r === "geschaeftsfuehrung" || r === "buero";
    // Verknüpft: ein oberster Ordner zählt auch als sichtbar, wenn darunter
    // ein sichtbarer Unterordner liegt (z. B. „08-Sonstiges/Fotos" für
    // Mitarbeiter) — was er darin sieht, begrenzt ohnehin die Datenbank.
    const topsMitSichtbaremKind = new Set(
      spOrdner.filter((o) => o.tiefe > 1 && allowedSet.has(o.ordner)).map((o) => spKey(o.top)),
    );
    return alleFolders.filter((f) => istPruefer || allowedSet.has(f.klasse) || topsMitSichtbaremKind.has(f.key)).map((f) =>
      // Für alle außer Büro/GF ist der Schriftverkehr nur der Berichtsordner
      f.klasse === "2-schriftverkehr" && !istPruefer && !verknuepft ? { ...f, label: "Berichte" } : f,
    );
  }, [role, rolleSchluessel, visibility, profile, alleFolders, verknuepft, spOrdner]);

  const folderMeta = (key: string | null | undefined): FolderDef =>
    alleFolders.find((f) => f.key === key) ??
    (FOLDERS.find((f) => f.key === (key ?? "92-sonstiges")) as FolderDef | undefined) ??
    (FOLDERS.find((f) => f.key === "92-sonstiges") as FolderDef);

  /** Bei verknüpfter Baustelle: der echte oberste Ordner einer Klasse. */
  const topFuerKlasse = (klasse: string): FolderDef | undefined =>
    alleFolders.find((f) => f.klasse === klasse && f.key !== SP_ROOT_KEY);

  /**
   * Schnellzugriff „Pläne / Fotos / Unterweisung" — bei jeder Baustelle
   * gleich, egal wie der Bauleiter seine Ordner nummeriert. Fotos und
   * Unterweisung dürfen auf einen noch nicht vorhandenen Unterordner
   * zeigen; angelegt wird er beim ersten Hochladen.
   */
  const schnellzugriff = useMemo(() => {
    type Ziel = { key: FolderKey; sub: string; label: string; icon: LucideIcon };
    const out: Ziel[] = [];
    const sichtbar = (key: FolderKey) => visibleFolders.some((f) => f.key === key);
    if (!verknuepft) {
      if (sichtbar("91-plaene")) out.push({ key: "91-plaene", sub: "", label: "Pläne", icon: FileText });
      if (sichtbar("fotos")) out.push({ key: "fotos", sub: "", label: "Fotos", icon: ImageIcon });
      if (sichtbar("evaluierung")) out.push({ key: "evaluierung", sub: "", label: "Unterweisung", icon: FileText });
      return out;
    }
    const plaene = topFuerKlasse("91-plaene");
    if (plaene && sichtbar(plaene.key)) out.push({ key: plaene.key, sub: "", label: "Pläne", icon: FileText });
    const bm = topFuerKlasse("1-baustellenmanagement");
    const fotoOrdner = [...spOrdner].filter((o) => o.ordner === "fotos").sort((a, b) => a.tiefe - b.tiefe)[0];
    if (fotoOrdner) {
      const key = spKey(fotoOrdner.top);
      if (sichtbar(key)) out.push({ key, sub: fotoOrdner.pfad.split("/").slice(1).join("/"), label: "Fotos", icon: ImageIcon });
    } else if (bm && sichtbar(bm.key)) {
      out.push({ key: bm.key, sub: "Fotos", label: "Fotos", icon: ImageIcon });
    }
    const unterweisung = spOrdner.find((o) => /unterweisung|evaluierung/i.test(o.name));
    if (unterweisung) {
      const key = spKey(unterweisung.top);
      if (sichtbar(key)) out.push({ key, sub: unterweisung.pfad.split("/").slice(1).join("/"), label: "Unterweisung", icon: FileText });
    } else if (bm && sichtbar(bm.key)) {
      out.push({ key: bm.key, sub: "Unterweisung", label: "Unterweisung", icon: FileText });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verknuepft, alleFolders, visibleFolders, spOrdner]);

  const load = async () => {
    setLoading(true);
    const { data: bst } = await supabase
      .from("baustellen")
      .select("sharepoint_item_id, bvh_name, kostenstelle")
      .eq("id", baustelleId)
      .maybeSingle();
    const istVerknuepft = !!(bst as any)?.sharepoint_item_id;
    setBaustelleName(
      bst ? [(bst as any).kostenstelle, (bst as any).bvh_name].filter(Boolean).join(" ") || null : null,
    );
    const [d, m, sp, uo] = await Promise.all([
      supabase
        .from("dokumente")
        .select("*")
        .eq("baustelle_id", baustelleId)
        .order("created_at", { ascending: false }),
      supabase
        .from("dokument_ordner")
        .select("*")
        .eq("baustelle_id", baustelleId),
      ladeSharePointDateien(baustelleId, istVerknuepft),
      istVerknuepft ? ladeSharePointUnterordner(baustelleId) : Promise.resolve([] as SharePointUnterordner[]),
    ]);
    setVerknuepft(istVerknuepft);
    setSpOrdner(uo);
    const alleEigene = (d.data as Dokument[]) ?? [];
    // Verknüpft: App-Dateien, die schon in SharePoint liegen, zeigt die App
    // als SharePoint-Datei — dort, wo sie wirklich liegen.
    // Erst ausblenden, wenn die SharePoint-Zeile wirklich da ist — sonst
    // verschwand eine frisch hochgeladene Datei bis zum nächsten Abgleich
    // (bis zu 10 Minuten) und wurde doppelt hochgeladen.
    const gespiegelteIds = new Set(sp.map((s) => s.dokument_id).filter(Boolean) as string[]);
    const eigene = istVerknuepft
      ? alleEigene.filter((x) => !gespiegelteIds.has(x.id))
      : alleEigene;

    // Anzeige-Ordner je Datei. Ohne Verknüpfung: der App-Ordner. Mit
    // Verknüpfung: der echte oberste SharePoint-Ordner („sp:<Name>").
    const topsAusDateien = new Set<string>();
    let wurzel = false;
    const gespiegelt: Dokument[] = sp.map((s) => {
      let key: string = s.ordner ?? "92-sonstiges";
      let sub: string | null = s.subpath;
      if (istVerknuepft) {
        const teile = s.sp_pfad.split("/");
        if (teile.length > 1) {
          key = spKey(teile[0]);
          topsAusDateien.add(teile[0]);
          sub = teile.slice(1, -1).join("/") || null;
        } else {
          key = SP_ROOT_KEY;
          wurzel = true;
          sub = null;
        }
      }
      return {
        id: SP_PREFIX + s.id,
        baustelle_id: s.baustelle_id,
        mitarbeiter_id: null,
        ordner: key,
        typ: null,
        dateiname: s.dateiname,
        storage_path: "",
        groesse: s.groesse,
        mimetype: s.mimetype,
        hochgeladen_von: null,
        notizen: s.geaendert_von ? `SharePoint · zuletzt ${s.geaendert_von}` : "SharePoint",
        created_at: s.geaendert_am ?? new Date(0).toISOString(),
        subpath: sub,
      } as Dokument;
    });
    let eigeneAnzeige = eigene;
    if (istVerknuepft) {
      const tops = new Map<string, string>();
      uo.filter((o) => o.tiefe === 1).forEach((o) => tops.set(o.ordner, o.name));
      const bm = tops.get("1-baustellenmanagement") ?? uo.find((o) => o.tiefe === 1)?.name ?? null;
      eigeneAnzeige = eigene.map((x) => {
        const ziel = (x as any).sharepoint_ziel_pfad as string | null;
        // „/" = direkt in den Baustellenordner hochgeladen
        const top = ziel === "/" ? "" : ziel ? ziel.split("/")[0] : (tops.get(x.ordner ?? "92-sonstiges") ?? bm);
        if (top) topsAusDateien.add(top);
        else wurzel = true;
        return { ...x, ordner: top ? spKey(top) : SP_ROOT_KEY };
      });
      if (!bm && eigene.length > 0) wurzel = true;
    }
    setSpTopsExtra([...topsAusDateien]);
    setHatWurzelDateien(wurzel);
    const liste = [...eigeneAnzeige, ...gespiegelt];
    setDocs(liste);
    setFolderMarkers((m.data as OrdnerMarker[]) ?? []);

    // Tiefer Link (?ordner=91-plaene) auf den echten Ordner umbiegen.
    if (istVerknuepft && deepLinkRef.current) {
      const klasse = deepLinkRef.current;
      deepLinkRef.current = null;
      const top = uo.find((o) => o.tiefe === 1 && o.ordner === klasse)?.name;
      setCurrentFolder(top ? spKey(top) : "root");
    }

    // Versand-Nachweis je Dokument: letzter Versand + Anzahl. Separat
    // geladen, weil die Protokoll-Tabelle nicht an dokumente hängt.
    if (eigene.length > 0) {
      const { data: vs } = await supabase
        .from("dokument_versand" as any)
        .select("dokument_id, empfaenger, versendet_am")
        .in(
          "dokument_id",
          eigene.map((x) => x.id),
        )
        .order("versendet_am", { ascending: false });
      const map = new Map<string, VersandInfo>();
      ((vs as any[]) ?? []).forEach((v) => {
        const cur = map.get(v.dokument_id);
        if (cur) cur.anzahl += 1;
        // absteigend sortiert → der erste Treffer ist der jüngste
        else map.set(v.dokument_id, { am: v.versendet_am, an: v.empfaenger, anzahl: 1 });
      });
      setVersand(map);
    } else {
      setVersand(new Map());
    }
    setLoading(false);
  };

  // Subpath zurücksetzen, wenn der Top-Level-Ordner wechselt — außer eine
  // Kachel (Fotos/Unterweisung) will direkt in einen Unterordner springen.
  const pendingSubRef = useRef<string | null>(
    new URLSearchParams(window.location.search).get("dok") ? new URLSearchParams(window.location.search).get("pfad") : null,
  );
  useEffect(() => {
    setCurrentSubpath(pendingSubRef.current ?? "");
    pendingSubRef.current = null;
  }, [currentFolder]);
  const springeZu = (key: FolderKey, sub: string) => {
    pendingSubRef.current = sub;
    if (currentFolder === key) setCurrentSubpath(sub);
    else setCurrentFolder(key);
  };

  // Visibility-Settings laden (einmalig)
  const [visGeladen, setVisGeladen] = useState(false);
  useEffect(() => {
    supabase
      .from("app_settings")
      .select("value")
      .eq("key", "ordner_visibility")
      .maybeSingle()
      .then(({ data }) => {
        if (data?.value) setVisibility(data.value as Visibility);
        setVisGeladen(true);
      });
  }, []);

  useEffect(() => {
    load();
  }, [baustelleId]);

  // Beim Öffnen frisch aus SharePoint abgleichen (der Server macht das
  // höchstens alle 2 Minuten) und danach neu laden, wenn sich etwas
  // geändert hat — sonst wären Änderungen bis zu einer Stunde alt.
  useEffect(() => {
    if (!verknuepft) return;
    let aktiv = true;
    supabase.functions
      .invoke("sharepoint-sync", { body: { modus: "spiegeln", baustelle_id: baustelleId } })
      .then(({ data }) => {
        const r = data as { neu?: number; geaendert?: number; weg?: number } | null;
        if (aktiv && r && (r.neu || r.geaendert || r.weg)) load();
      })
      .catch(() => undefined);
    return () => {
      aktiv = false;
    };
  }, [baustelleId, verknuepft]);

  // upload-Folder zurücksetzen falls aktueller Default nicht erlaubt
  useEffect(() => {
    if (visibleFolders.length === 0) return;
    if (!visibleFolders.some((f) => f.key === uploadFolder)) {
      setUploadFolder(visibleFolders[0].key);
    }
  }, [visibleFolders]);

  // Wenn im aktuellen Ordner kein Recht mehr (oder den gemerkten Ordner gibt es
  // nicht mehr) → zurück zur Wurzel. Erst wenn Ordner und Rechte geladen sind.
  useEffect(() => {
    if (currentFolder === "root" || loading || !visGeladen) return;
    if (!visibleFolders.some((f) => f.key === currentFolder)) {
      setCurrentFolder("root");
    }
  }, [visibleFolders, currentFolder, loading, visGeladen]);

  // Offenen Ordner in die Adresse schreiben (ersetzt, kein neuer Verlaufseintrag)
  useEffect(() => {
    if (loading) return; // gemerkten Ordner nicht vor dem Laden überschreiben
    suchParameterSetzen(navigate, {
      dok: currentFolder === "root" ? null : currentFolder,
      pfad: currentFolder === "root" || !currentSubpath ? null : currentSubpath,
      ordner: null,
    });
  }, [currentFolder, currentSubpath, loading]); // eslint-disable-line react-hooks/exhaustive-deps

  // Letzte hochgeladene Datei pro Top-Level-Ordner (für „aktualisiert" Datum in Wurzel)
  const folderStats = useMemo(() => {
    const stats: Record<string, { count: number; latest: string | null }> = {};
    visibleFolders.forEach((f) => {
      stats[f.key] = { count: 0, latest: null };
    });
    docs.forEach((d) => {
      const k = (d.ordner ?? "92-sonstiges") as OrdnerKey;
      if (!stats[k]) return;
      stats[k].count++;
      if (!stats[k].latest || d.created_at > stats[k].latest) {
        stats[k].latest = d.created_at;
      }
    });
    return stats;
  }, [docs, visibleFolders]);

  // Dateien im aktuellen Top-Folder + Subpath (exakt)
  const filtered = useMemo(() => {
    if (currentFolder === "root") return [] as Dokument[];
    const list = docs.filter(
      (d) =>
        (d.ordner ?? "92-sonstiges") === currentFolder &&
        (d.subpath ?? "") === currentSubpath,
    );
    // Sortierung nach gewähltem Key (mit secondary fallback auf name asc).
    const collator = new Intl.Collator("de-AT", { sensitivity: "base", numeric: true });
    const ext = (n: string) => (n.split(".").pop() ?? "").toLowerCase();
    const sorted = [...list].sort((a, b) => {
      let cmp = 0;
      if (sortBy === "name") cmp = collator.compare(a.dateiname, b.dateiname);
      else if (sortBy === "size") cmp = (a.groesse ?? 0) - (b.groesse ?? 0);
      else if (sortBy === "type") cmp = collator.compare(ext(a.dateiname), ext(b.dateiname));
      else cmp = (a.created_at > b.created_at ? 1 : a.created_at < b.created_at ? -1 : 0);
      if (cmp === 0) cmp = collator.compare(a.dateiname, b.dateiname);
      return sortDir === "asc" ? cmp : -cmp;
    });
    return sorted;
  }, [docs, currentFolder, currentSubpath, sortBy, sortDir]);

  // Direkte Unterordner im aktuellen Pfad (aus Files + leeren Folder-Markern)
  const subfolders = useMemo(() => {
    if (currentFolder === "root") return [];
    const allSubpaths: (string | null)[] = [];
    docs.forEach((d) => {
      if ((d.ordner ?? "92-sonstiges") === currentFolder) allSubpaths.push(d.subpath);
    });
    folderMarkers.forEach((m) => {
      if (m.ordner === currentFolder) allSubpaths.push(m.subpath);
    });
    // Echte SharePoint-Ordner — auch leere.
    spOrdner.forEach((o) => {
      if (o.tiefe > 1 && spKey(o.top) === currentFolder) {
        allSubpaths.push(o.pfad.split("/").slice(1).join("/"));
      }
    });
    return getDirectSubfolders(allSubpaths, currentSubpath);
  }, [docs, folderMarkers, spOrdner, currentFolder, currentSubpath]);

  // Statistik pro Unterordner (Anzahl darunter, latest)
  const subfolderStats = useMemo(() => {
    if (currentFolder === "root") return {} as Record<string, { count: number; latest: string | null }>;
    const stats: Record<string, { count: number; latest: string | null }> = {};
    subfolders.forEach((s) => (stats[s] = { count: 0, latest: null }));
    const prefix = currentSubpath ? currentSubpath + "/" : "";
    docs.forEach((d) => {
      if ((d.ordner ?? "92-sonstiges") !== currentFolder) return;
      const sp = d.subpath ?? "";
      if (currentSubpath && !sp.startsWith(prefix)) return;
      if (!currentSubpath && !sp) return;
      const rest = currentSubpath ? sp.slice(prefix.length) : sp;
      const first = rest.split("/")[0];
      if (!first || !stats[first]) return;
      stats[first].count++;
      if (!stats[first].latest || d.created_at > stats[first].latest!) {
        stats[first].latest = d.created_at;
      }
    });
    return stats;
  }, [docs, subfolders, currentFolder, currentSubpath]);

  type UploadItem = { file: File; subpath: string };

  const uploadItems = async (items: UploadItem[], folder: FolderKey) => {
    if (items.length === 0) return;
    const { data: u } = await supabase.auth.getUser();
    let success = 0;
    let skipped = 0;
    for (let i = 0; i < items.length; i++) {
      const { subpath } = items[i];
      // Handy-Fotos im HEIC-Format zeigt Chrome/Edge nicht an → als JPG ablegen
      const file = await heicDateiAlsJpg(items[i].file);
      if (file.size > MAX_UPLOAD_BYTES) {
        toast({
          variant: "destructive",
          title: `„${file.name}" zu groß`,
          description: `Maximal 50 MB pro Datei (${(file.size / 1024 / 1024).toFixed(1)} MB).`,
        });
        skipped++;
        continue;
      }
      setUploading({ name: file.name, idx: i + 1, total: items.length });
      const safeName = sanitizeStorageName(file.name);
      const sub = subpath ? subpath.split("/").map(sanitizeFolderName).filter(Boolean).join("/") : "";
      // Speicher-Schlüssel ohne Umlaute (Supabase lehnt sie ab); der
      // Unterpfad in der Tabelle behält die echten Namen.
      const subStorageSegment = sub ? `${sub.split("/").map(speicherPfadTeil).join("/")}/` : "";
      // Echter SharePoint-Ordner als Ziel; die Klasse (Rechte, Speicherpfad)
      // ergibt sich aus oberstem Ordner UND Unterordner — „…/Fotos" ist Fotos.
      const spTop = spTopName(folder);
      const klasse = spTop !== null ? pfadKlasse(spTop, sub) : folder;
      const path = `${baustelleId}/${klasse}/${subStorageSegment}${Date.now()}_${safeName}`;
      const { error: upErr } = await supabase.storage
        .from("baustellen")
        .upload(path, file, { contentType: file.type || undefined });
      if (upErr) {
        toast({
          variant: "destructive",
          title: `Upload-Fehler: ${file.name}`,
          description: upErr.message,
        });
        continue;
      }
      const { error: dbErr } = await supabase.from("dokumente").insert({
        baustelle_id: baustelleId,
        ordner: klasse,
        subpath: sub || null,
        sharepoint_ziel_pfad: spTop === null ? null : spTop || "/",
        dateiname: file.name,
        storage_path: path,
        mimetype: file.type,
        groesse: file.size,
        hochgeladen_von: u.user?.id ?? null,
      } as any);
      if (dbErr) {
        toast({
          variant: "destructive",
          title: "DB-Fehler",
          description: dbErr.message,
        });
        await supabase.storage.from("baustellen").remove([path]);
        continue;
      }
      success++;
    }
    setUploading(null);
    if (success > 0) {
      toast({
        title: `${success} Datei${success > 1 ? "en" : ""} hochgeladen${
          skipped > 0 ? ` · ${skipped} übersprungen` : ""
        }`,
      });
      setCurrentFolder(folder);
      // Gleich weiter nach SharePoint — sonst wartet es bis zum Zeitplan.
      sharePointHochladenAnstossen(baustelleId);
    }
    load();
  };

  // Convenience: alte upload-Signatur weiterhin nutzbar (lädt in currentSubpath)
  const upload = (files: FileList | File[] | null, folder: FolderKey, subpathOverride?: string | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files);
    const sub = subpathOverride ?? (currentFolder === folder ? currentSubpath : "");
    const items: UploadItem[] = list.map((f) => ({ file: f, subpath: sub }));
    return uploadItems(items, folder);
  };

  /** Plan-Viewer-Tab zu einer Datei (PDF/Bild). */
  const planTab = (d: Dokument): PlanTab => ({
    key: istSharePointId(d.id) ? d.id : `dok:${d.id}`,
    dateiname: d.dateiname,
    mimetype: d.mimetype,
    baustelleId,
    baustelleName,
    storagePath: istSharePointId(d.id) ? null : d.storage_path,
    ordnerKey: d.ordner,
    subpath: d.subpath ?? "",
  });

  const open = async (d: Dokument) => {
    // Pläne (PDF) und Bilder öffnen im Plan-Viewer — mit einem Klick, in
    // einem eigenen Tab (Wunsch S. Egger, 18.11.2026).
    // Fotos außerhalb der Pläne-Ordner bleiben in der einfachen Ansicht.
    const istPdfDatei = isPdf(d.mimetype) || /\.pdf$/i.test(d.dateiname);
    if (planFaehig(d.dateiname, d.mimetype) && (istPdfDatei || folderMeta(d.ordner).klasse === "91-plaene")) {
      planViewer.oeffnen(planTab(d));
      return;
    }
    // Nur die zuletzt angeforderte Datei anzeigen — beim schnellen Weiterblättern
    // können SharePoint-Antworten in anderer Reihenfolge ankommen.
    const anfrage = ++viewerAnfrage.current;
    if (istSharePointId(d.id)) {
      // Inhalt liegt in SharePoint — Adresse wird kurzfristig geholt.
      const ziel = await sharePointDateiUrl(d.id);
      if (anfrage !== viewerAnfrage.current) return;
      if (!ziel) {
        toast({
          variant: "destructive",
          title: "Datei nicht erreichbar",
          description: "Die Datei liegt in SharePoint und konnte nicht geöffnet werden.",
        });
        return;
      }
      setViewerDocId(d.id);
      setViewerItem({
        bucket: "baustellen",
        storage_path: "",
        dateiname: ziel.dateiname,
        mimetype: ziel.mimetype,
        direkt_url: ziel.url,
        download_url: ziel.download_url,
        web_url: ziel.web_url,
      });
      return;
    }
    setViewerDocId(d.id);
    setViewerItem({
      bucket: "baustellen",
      storage_path: d.storage_path,
      dateiname: d.dateiname,
      mimetype: d.mimetype,
    });
  };

  // Fotos im selben Ordner groß ansehen und mit Pfeilen/Wischen weiterblättern
  // (Wunsch J. Maurer, 18.11.2026). Bilder, die im Plan-Viewer aufgehen, nicht.
  const blaetterListe = filtered.filter(
    (d) =>
      (isImage(d.mimetype) || /\.(jpe?g|png|gif|webp|bmp|heic|heif)$/i.test(d.dateiname)) &&
      !(planFaehig(d.dateiname, d.mimetype) && folderMeta(d.ordner).klasse === "91-plaene"),
  );
  const blaetterIndex = viewerDocId ? blaetterListe.findIndex((d) => d.id === viewerDocId) : -1;
  const blaetterBar = !!viewerItem && blaetterIndex >= 0 && blaetterListe.length > 1;
  const blaettern = (schritt: number) => {
    if (!blaetterBar) return;
    const n = blaetterListe.length;
    open(blaetterListe[(blaetterIndex + schritt + n) % n]);
  };

  /** Datei auf das Gerät laden — für eigene wie für SharePoint-Dateien. */
  const herunterladen = async (d: Dokument, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (istSharePointId(d.id)) {
      const ziel = await sharePointDateiUrl(d.id);
      if (!ziel) {
        toast({
          variant: "destructive",
          title: "Download nicht möglich",
          description: "Die Datei liegt in SharePoint und war nicht erreichbar.",
        });
        return;
      }
      dateiHerunterladen(ziel.download_url, ziel.dateiname);
      return;
    }
    const { data, error } = await supabase.storage
      .from("baustellen")
      .createSignedUrl(d.storage_path, 120, { download: d.dateiname });
    if (error || !data) {
      toast({ variant: "destructive", title: "Download fehlgeschlagen", description: error?.message });
      return;
    }
    dateiHerunterladen(data.signedUrl, d.dateiname);
  };

  /** Hinweis, wenn jemand eine gespiegelte Datei bearbeiten will. */
  const nurLesenHinweis = () =>
    toast({
      title: "Datei aus SharePoint",
      description:
        "Diese Datei liegt in SharePoint und wird hier nur angezeigt. Geändert oder gelöscht wird sie dort.",
    });

  const sendOne = (d: Dokument, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (istSharePointId(d.id)) {
      nurLesenHinweis();
      return;
    }
    setSendItems([
      {
        id: d.id,
        bucket: "baustellen",
        storage_path: d.storage_path,
        dateiname: d.dateiname,
        groesse: d.groesse,
        mimetype: d.mimetype,
      },
    ]);
  };

  // ─── Selection-Helpers (Windows-Explorer-Verhalten) ──────────────────
  /** Toggle einer einzelnen ID — mit Ctrl/Meta erweitert, ohne setzt nur diese. */
  const toggleSelection = (id: string, e?: React.MouseEvent) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (e?.ctrlKey || e?.metaKey) {
        if (next.has(id)) next.delete(id);
        else next.add(id);
      } else if (e?.shiftKey && filtered.length > 0) {
        // Range-Select: zwischen letzter-selektierter und id im aktuellen filtered
        const ids = filtered.map((d) => d.id);
        const last = [...next].pop();
        if (last) {
          const a = ids.indexOf(last);
          const b = ids.indexOf(id);
          if (a >= 0 && b >= 0) {
            const [lo, hi] = a < b ? [a, b] : [b, a];
            for (let i = lo; i <= hi; i++) next.add(ids[i]);
            return next;
          }
        }
        next.add(id);
      } else {
        next.clear();
        next.add(id);
      }
      return next;
    });
  };
  /** Alle Pläne der Baustelle (Ordner „Pläne“ samt Unterordnern), die der Viewer zeigen kann. */
  const plaeneDerBaustelle = useMemo(
    () => docs.filter((d) => planFaehig(d.dateiname, d.mimetype) && folderMeta(d.ordner).klasse === "91-plaene"),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [docs, alleFolders],
  );
  const alleOfflineSpeichern = async () => {
    const liste = plaeneDerBaustelle;
    let ok = 0;
    setOfflineLaeuft({ fertig: 0, gesamt: liste.length });
    for (const d of liste) {
      try {
        await offlineSpeichern(planTab(d));
        ok++;
      } catch {
        /* einzelne Datei nicht erreichbar → weiter */
      }
      setOfflineLaeuft((v) => (v ? { ...v, fertig: v.fertig + 1 } : v));
    }
    setOfflineLaeuft(null);
    toast({
      title: `${ok} von ${liste.length} Plänen offline gespeichert`,
      description: "Ohne Netz zu finden im Menü unter „Pläne“.",
      ...(ok < liste.length ? { variant: "destructive" as const } : {}),
    });
  };

  /** Ein Klick öffnet (auch am Tablet). Auswählen: Kästchen, Strg/Umschalt
   *  oder — sobald etwas ausgewählt ist — jeder weitere Klick. */
  const klick = (d: Dokument, e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || selected.size > 0) toggleSelection(d.id, e);
    else void open(d);
  };
  const clearSelection = () => setSelected(new Set());
  const selectAll = () => setSelected(new Set(filtered.map((d) => d.id)));

  const selectedDocs = useMemo(
    () => filtered.filter((d) => selected.has(d.id)),
    [filtered, selected],
  );

  /** Mehrere Dateien per Mail senden (Bulk). Gespiegelte bleiben außen vor. */
  const sendSelected = () => {
    const eigeneAuswahl = selectedDocs.filter((d) => !istSharePointId(d.id));
    if (eigeneAuswahl.length < selectedDocs.length) nurLesenHinweis();
    if (eigeneAuswahl.length === 0) return;
    setSendItems(
      eigeneAuswahl.map((d) => ({
        id: d.id,
        bucket: "baustellen",
        storage_path: d.storage_path,
        dateiname: d.dateiname,
        groesse: d.groesse,
        mimetype: d.mimetype,
      })),
    );
  };

  /** Mehrere Dateien löschen (Bulk).
   *  Reihenfolge bewusst: ERST DB-Zeilen löschen (mit RLS-Count-Check via
   *  .select()), NUR die tatsächlich gelöschten danach aus dem Storage
   *  entfernen. Vorher wurde das Storage-Objekt zuerst gelöscht — wenn
   *  RLS den DB-Delete dann still blockte (0 rows, kein error), blieb
   *  eine Geisterzeile mit unwiederbringlich zerstörter Datei zurück. */
  const deleteSelected = async () => {
    // Dateien aus SharePoint werden hier nie gelöscht — weder dort noch hier.
    const loeschbar = selectedDocs.filter((d) => !istSharePointId(d.id));
    if (loeschbar.length < selectedDocs.length) nurLesenHinweis();
    if (loeschbar.length === 0) return;
    const ok = window.confirm(
      loeschbar.length === 1
        ? `Datei "${loeschbar[0].dateiname}" löschen?`
        : `${loeschbar.length} Dateien löschen?`,
    );
    if (!ok) return;
    const ids = loeschbar.map((d) => d.id);
    const { data: deleted, error } = await supabase
      .from("dokumente")
      .delete()
      .in("id", ids)
      .select("id, storage_path");
    if (error) {
      toast({
        variant: "destructive",
        title: "Löschen fehlgeschlagen",
        description: error.message,
      });
      return;
    }
    const deletedRows = deleted ?? [];
    if (deletedRows.length > 0) {
      const paths = deletedRows
        .map((d) => d.storage_path)
        .filter(Boolean) as string[];
      if (paths.length > 0) {
        const { error: storageErr } = await supabase.storage
          .from("baustellen")
          .remove(paths);
        if (storageErr) console.error("Storage-Delete-Fehler:", storageErr);
      }
    }
    const blocked = ids.length - deletedRows.length;
    if (blocked > 0) {
      toast({
        variant: "destructive",
        title:
          deletedRows.length > 0
            ? `${deletedRows.length} gelöscht, ${blocked} nicht erlaubt`
            : "Keine Berechtigung",
        description:
          "Dateien anderer Benutzer können nur Admins löschen.",
      });
    } else {
      toast({ title: `${deletedRows.length} Datei(en) gelöscht` });
    }
    clearSelection();
    load();
  };

  /** Inline-Umbenennen einer einzelnen Datei. */
  const startRename = (d: Dokument) => {
    if (istSharePointId(d.id)) {
      nurLesenHinweis();
      return;
    }
    setRenamingId(d.id);
    setRenameValue(d.dateiname);
  };
  const commitRename = async () => {
    if (!renamingId) return;
    const newName = renameValue.trim();
    if (!newName) {
      setRenamingId(null);
      return;
    }
    const current = docs.find((x) => x.id === renamingId);
    if (!current || current.dateiname === newName) {
      setRenamingId(null);
      return;
    }
    // .select() + Zeilenzahl: ohne das meldete die App „Umbenannt", auch
    // wenn RLS den Update verwarf (fremdes Dokument) — 0 Zeilen liefern
    // error=null.
    const { data, error } = await supabase
      .from("dokumente")
      .update({ dateiname: newName })
      .eq("id", renamingId)
      .select("id");
    if (error) {
      toast({ variant: "destructive", title: "Umbenennen fehlgeschlagen", description: error.message });
    } else if (!data || data.length === 0) {
      toast({
        variant: "destructive",
        title: "Nicht umbenannt",
        description: "Keine Berechtigung für diese Datei.",
      });
    } else {
      toast({ title: "Umbenannt", description: newName });
    }
    setRenamingId(null);
    load();
  };
  const cancelRename = () => setRenamingId(null);

  /** Dateien in einen anderen Ordner verschieben — DB-only (Storage-Pfad
   *  bleibt; Frontend liest nur ordner+subpath). */
  const moveSelected = () => {
    const beweglich = selectedDocs.filter((d) => !istSharePointId(d.id));
    if (beweglich.length < selectedDocs.length) nurLesenHinweis();
    if (beweglich.length === 0) return;
    setMoveItems(beweglich);
  };
  const performMove = async (targetOrdner: FolderKey, targetSubpath: string) => {
    if (!moveItems) return;
    await moveByIds(moveItems.map((d) => d.id), targetOrdner, targetSubpath);
    setMoveItems(null);
  };
  /** Direkter Move per IDs — wird sowohl vom Verschieben-Dialog als auch
   *  von Drag&Drop verwendet. */
  const moveByIds = async (
    roheIds: string[],
    targetOrdner: FolderKey,
    targetSubpath: string,
  ) => {
    const ids = roheIds.filter((id) => !istSharePointId(id));
    if (ids.length < roheIds.length) nurLesenHinweis();
    if (ids.length === 0) return;
    const zielTop = spTopName(targetOrdner);
    const { data, error } = await supabase
      .from("dokumente")
      .update({
        ordner: zielTop !== null ? pfadKlasse(zielTop, targetSubpath) : targetOrdner,
        subpath: targetSubpath || null,
        ...(zielTop !== null ? { sharepoint_ziel_pfad: zielTop || "/" } : {}),
      } as any)
      .in("id", ids)
      .select("id");
    if (error) {
      toast({
        variant: "destructive",
        title: "Verschieben fehlgeschlagen",
        description: error.message,
      });
      return;
    }
    // Echte Zahl statt ids.length — sonst „5 verschoben", obwohl RLS 3
    // davon still verworfen hat.
    const bewegt = data?.length ?? 0;
    if (bewegt === 0) {
      toast({
        variant: "destructive",
        title: "Nicht verschoben",
        description: "Keine Berechtigung für diese Dateien.",
      });
      return;
    }
    toast({
      title: `${bewegt} Datei(en) verschoben`,
      description:
        (bewegt < ids.length ? `${ids.length - bewegt} ohne Berechtigung übersprungen · ` : "") +
        `→ ${folderMeta(targetOrdner).label}${targetSubpath ? ` / ${targetSubpath}` : ""}`,
    });
    clearSelection();
    load();
  };

  /** Custom MIME-Type, um interne File-Drags von externen
   *  Browser-File-Drops zu unterscheiden. */
  const INTERNAL_DRAG_MIME = "application/x-willroider-files";

  /** Beim Start eines internen File-Drags: alle aktuell selektierten
   *  IDs (oder die einzelne gerade-gedragte ID) als Quelle speichern. */
  const handleFileDragStart = (
    e: React.DragEvent,
    d: Dokument,
  ) => {
    // Wenn die gezogene Datei nicht in der Selektion ist, ziehen wir
    // nur diese eine — Windows-Verhalten.
    const ids = selected.has(d.id) && selected.size > 1
      ? [...selected]
      : [d.id];
    e.dataTransfer.setData(INTERNAL_DRAG_MIME, JSON.stringify(ids));
    e.dataTransfer.effectAllowed = "move";
  };

  /** Drop-Handler-Wrapper: erkennt internal (Move) vs external (Upload). */
  const handleDropOnFolder = (
    targetOrdner: FolderKey,
    targetSubpath: string,
  ) => async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    // Internal drag → move
    const raw = e.dataTransfer.getData(INTERNAL_DRAG_MIME);
    if (raw) {
      try {
        const ids = JSON.parse(raw) as string[];
        // Selbst-Drops ignorieren (alle Files schon im Ziel)
        const movable = docs.filter(
          (d) =>
            ids.includes(d.id) &&
            ((d.ordner ?? "92-sonstiges") !== targetOrdner ||
              (d.subpath ?? "") !== targetSubpath),
        );
        if (movable.length === 0) return;
        await moveByIds(movable.map((d) => d.id), targetOrdner, targetSubpath);
        return;
      } catch {
        /* fallthrough auf upload */
      }
    }
    // External drag → upload
    const dropped = await readDropFiles(e);
    if (dropped.length === 0) return;
    const items: UploadItem[] = dropped.map((dd) => ({
      file: dd.file,
      subpath: targetSubpath
        ? joinSubpath(targetSubpath, dd.relativePath)
        : dd.relativePath,
    }));
    uploadItems(items, targetOrdner);
  };

  const remove = async (d: Dokument, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (istSharePointId(d.id)) {
      nurLesenHinweis();
      return;
    }
    if (!confirm(`Datei "${d.dateiname}" löschen?`)) return;
    // Erst DB (mit RLS-Count-Check), dann Storage — siehe deleteSelected.
    const { data: deleted, error } = await supabase
      .from("dokumente")
      .delete()
      .eq("id", d.id)
      .select("id");
    if (error || !deleted || deleted.length === 0) {
      toast({
        variant: "destructive",
        title: "Löschen fehlgeschlagen",
        description:
          error?.message ??
          "Keine Berechtigung — Dateien anderer Benutzer können nur Admins löschen.",
      });
      return;
    }
    const { error: storageErr } = await supabase.storage
      .from("baustellen")
      .remove([d.storage_path]);
    if (storageErr) console.error("Storage-Delete-Fehler:", storageErr);
    toast({ title: "Datei gelöscht" });
    load();
  };

  /** Wohin Fotos gehen — Kachel „Fotos", sonst App-Ordner „fotos". */
  const fotoZiel = (): { key: FolderKey; sub: string } => {
    const z = schnellzugriff.find((s) => s.label === "Fotos");
    return z ? { key: z.key, sub: z.sub } : { key: "fotos", sub: "" };
  };

  const triggerCamera = () => {
    const z = fotoZiel();
    setUploadFolder(z.key);
    setUploadSub(z.sub);
    cameraRef.current?.click();
  };

  const triggerUpload = () => {
    // In der Ordner-Ansicht → in diesen Ordner. In Wurzel → Fotos als Default.
    if (currentFolder === "root") {
      const z = fotoZiel();
      setUploadFolder(z.key);
      setUploadSub(z.sub);
    } else {
      setUploadFolder(currentFolder);
      setUploadSub(null);
    }
    fileRef.current?.click();
  };

  // Aktueller Drop-Target-Ordner für Folder-View (Paste oder Whitespace-
  // Drop landet im aktuellen Sub-Pfad). Im Root-View gibt es bewusst
  // KEINEN Default mehr — Drops müssen explizit auf einer Folder-Zeile
  // landen, sonst Toast.
  const defaultDropFolder: FolderKey | null =
    currentFolder === "root" ? null : currentFolder;

  // Drag&Drop für die gesamte Component (Windows-Explorer-Verhalten):
  //  - Root-View: nur die Folder-Rows sind echte Drop-Targets; Whitespace-
  //    Drop zeigt einen Hinweis-Toast und tut sonst nichts.
  //  - Folder-View: Whitespace-Drop lädt in den aktuellen (Sub-)Ordner.
  const onDragOver = (e: React.DragEvent) => {
    const types = e.dataTransfer?.types;
    const isExternal = types?.includes("Files");
    const isInternal = types?.includes(INTERNAL_DRAG_MIME);
    if (isExternal || isInternal) {
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = isInternal ? "move" : "copy";
      }
      setDragOver(true);
    }
  };
  const onDragLeave = (e: React.DragEvent) => {
    // Nur leaven wenn wir wirklich den Wrapper verlassen (nicht ein Kind-Element)
    if (e.currentTarget === e.target) setDragOver(false);
  };
  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    // Interner Drag (Datei wird umsortiert) ── hat Vorrang vor externen
    // Files (Cross-Browser sind beide manchmal gleichzeitig sichtbar).
    const internalRaw = e.dataTransfer.getData(INTERNAL_DRAG_MIME);
    if (internalRaw) {
      if (defaultDropFolder === null) {
        toast({
          title: "Bitte direkt auf einen Ordner ziehen",
          description:
            "Im Übersichts-Modus brauchst du einen konkreten Ziel-Ordner — fall auf eine Ordner-Zeile.",
        });
        return;
      }
      // In den aktuellen (Sub)folder droppen.
      try {
        const ids = JSON.parse(internalRaw) as string[];
        const movable = docs.filter(
          (d) =>
            ids.includes(d.id) &&
            ((d.ordner ?? "92-sonstiges") !== defaultDropFolder ||
              (d.subpath ?? "") !== currentSubpath),
        );
        if (movable.length === 0) return;
        await moveByIds(movable.map((d) => d.id), defaultDropFolder, currentSubpath);
      } catch {
        /* ignore */
      }
      return;
    }
    if (defaultDropFolder === null) {
      // Root-View: Whitespace-Drop ist KEIN Upload — der User soll
      // direkt auf einen der Ordner zielen.
      const dropped = await readDropFiles(e);
      if (dropped.length > 0) {
        toast({
          title: "Bitte direkt auf einen Ordner ziehen",
          description:
            "In der Übersicht haben wir keinen Default-Ordner — direkt auf eine Ordner-Zeile (z. B. 1-Baustellenmanagement oder Fotos) fallen lassen.",
        });
      }
      return;
    }
    const dropped = await readDropFiles(e);
    if (dropped.length === 0) return;
    const items: UploadItem[] = dropped.map((d) => ({
      file: d.file,
      subpath: joinSubpath(currentSubpath, d.relativePath),
    }));
    uploadItems(items, defaultDropFolder);
  };

  // Drop auf einer Top-Folder-Zeile (im Wurzel-View): immer in den
  // jeweiligen Top-Ordner, ohne Subpath.
  const dropOnTopFolder = (folder: FolderKey) => handleDropOnFolder(folder, "");
  // Drop auf einer Unterordner-Zeile: in den aktuellen Top-Folder, in
  // den angegebenen subpath (oder dessen Sub-Pfad-Joiner).
  const dropOnSubfolder = (folderName: string) => (e: React.DragEvent) => {
    if (currentFolder === "root") return;
    const target = joinSubpath(currentSubpath, folderName);
    return handleDropOnFolder(currentFolder, target)(e);
  };

  // Paste aus Zwischenablage (z.B. Screenshot)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      // Nicht hijacken, wenn der User gerade in einem Input/Textarea tippt
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const files = e.clipboardData?.files;
      if (!files || files.length === 0) return;
      e.preventDefault();
      if (defaultDropFolder === null) {
        // Im Root-View: Paste landet kommentarlos im Fotos-Ordner —
        // ist die gängigste Erwartung beim Screenshot-Einfügen.
        const z = fotoZiel();
        upload(files, z.key, z.sub);
      } else {
        upload(files, defaultDropFolder);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [baustelleId, currentFolder, currentSubpath]);

  // Windows-Explorer-Tastatur: Entf, F2, Strg+A, Esc — aber nur, wenn
  // gerade kein Input/Textarea/contentEditable den Fokus hat.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      // Nur im File-View aktiv (nicht im Wurzel-Ordner-Picker).
      if (currentFolder === "root") return;

      // Strg/Cmd + A → alle im aktuellen Folder markieren
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        if (filtered.length === 0) return;
        e.preventDefault();
        selectAll();
        return;
      }
      // Esc → Auswahl löschen oder Rename abbrechen
      if (e.key === "Escape") {
        if (renamingId) {
          cancelRename();
          return;
        }
        if (selected.size > 0) {
          e.preventDefault();
          clearSelection();
        }
        return;
      }
      // Entf → ausgewählte löschen
      if (e.key === "Delete" || e.key === "Backspace") {
        if (selected.size === 0) return;
        e.preventDefault();
        deleteSelected();
        return;
      }
      // F2 → genau 1 ausgewählt → umbenennen
      if (e.key === "F2") {
        if (selected.size !== 1) return;
        const d = filtered.find((x) => selected.has(x.id));
        if (!d) return;
        e.preventDefault();
        startRename(d);
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentFolder, currentSubpath, selected, renamingId, filtered]);

  // Neuer Unterordner anlegen (Marker in DB)
  const createSubfolder = async () => {
    if (currentFolder === "root") return;
    const name = sanitizeFolderName(newFolderName);
    if (!name) {
      toast({ variant: "destructive", title: "Ungültiger Name" });
      return;
    }
    const newSub = joinSubpath(currentSubpath, name);
    // Schon vorhanden?
    if (subfolders.includes(name)) {
      toast({ variant: "destructive", title: `„${name}" existiert bereits` });
      return;
    }
    const { data: u } = await supabase.auth.getUser();
    const { error } = await supabase.from("dokument_ordner").insert({
      baustelle_id: baustelleId,
      ordner: currentFolder,
      subpath: newSub,
      created_by: u.user?.id ?? null,
    } as any);
    if (error) {
      toast({ variant: "destructive", title: "Fehler", description: error.message });
      return;
    }
    setNewFolderOpen(false);
    setNewFolderName("");
    toast({ title: `Ordner „${name}" erstellt` });
    load();
  };

  const enterSubfolder = (name: string) => {
    setCurrentSubpath((p) => joinSubpath(p, name));
  };

  const breadcrumbSegments = currentSubpath ? currentSubpath.split("/").filter(Boolean) : [];
  const goToBreadcrumb = (idx: number) => {
    // -1 = Top-Folder-Wurzel (kein subpath), 0..n = Index der Segmente
    if (idx < 0) {
      setCurrentSubpath("");
    } else {
      setCurrentSubpath(breadcrumbSegments.slice(0, idx + 1).join("/"));
    }
  };

  return (
    <div
      ref={wrapperRef}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={`space-y-3 relative rounded-lg transition ${
        dragOver ? "ring-2 ring-primary ring-offset-2 bg-primary/5" : ""
      }`}
    >
      {dragOver && (
        <div
          className={`pointer-events-none absolute inset-0 z-10 flex items-start justify-center pt-4 rounded-lg border-2 border-dashed ${
            defaultDropFolder === null
              ? "bg-amber-50/70 border-amber-400"
              : "bg-primary/10 border-primary"
          }`}
        >
          <div className="text-center bg-background/95 px-4 py-3 rounded-md shadow">
            <Upload
              className={`h-6 w-6 mx-auto mb-1 ${
                defaultDropFolder === null ? "text-amber-700" : "text-primary"
              }`}
            />
            <div className="text-sm font-semibold">
              {defaultDropFolder === null
                ? "Auf einen Ordner unten ablegen"
                : "Dateien hier ablegen"}
            </div>
            <div className="text-[11px] text-muted-foreground">
              {defaultDropFolder === null
                ? "→ Whitespace zählt nicht — direkt auf eine Zeile ziehen"
                : `→ Ordner: ${folderMeta(defaultDropFolder).label}${currentSubpath ? ` / ${currentSubpath}` : ""}`}
            </div>
          </div>
        </div>
      )}
      <input
        type="file"
        accept="image/*"
        capture="environment"
        ref={cameraRef}
        className="hidden"
        onChange={(e) => {
          upload(e.target.files, uploadFolder, uploadSub);
          setUploadSub(null);
          if (cameraRef.current) cameraRef.current.value = "";
        }}
      />
      <input
        type="file"
        multiple
        ref={fileRef}
        className="hidden"
        onChange={(e) => {
          upload(e.target.files, uploadFolder, uploadSub);
          setUploadSub(null);
          if (fileRef.current) fileRef.current.value = "";
        }}
      />

      {/* Breadcrumb / Header-Zeile */}
      <div className="flex items-center gap-2 flex-wrap">
        {currentFolder === "root" ? (
          <div className="flex items-center gap-1.5 text-sm font-semibold">
            <Home className="h-4 w-4 text-muted-foreground" />
            Dokumente
          </div>
        ) : (
          <>
            <Button
              variant="outline"
              size="sm"
              className="h-8"
              onClick={() => {
                if (currentSubpath) {
                  // eine Ebene hoch
                  const seg = breadcrumbSegments.slice(0, -1).join("/");
                  setCurrentSubpath(seg);
                } else {
                  setCurrentFolder("root");
                }
              }}
            >
              <ArrowLeft className="h-4 w-4 mr-1" />
              Zurück
            </Button>
            <div className="flex items-center gap-1 text-sm flex-wrap">
              <button
                onClick={() => setCurrentFolder("root")}
                className="text-muted-foreground hover:text-foreground hover:underline inline-flex items-center gap-1"
              >
                <Home className="h-3.5 w-3.5" />
                Dokumente
              </button>
              <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
              <button
                onClick={() => setCurrentSubpath("")}
                className={`hover:underline ${
                  currentSubpath ? "text-muted-foreground" : "font-semibold"
                }`}
              >
                {folderMeta(currentFolder).label}
              </button>
              {breadcrumbSegments.map((seg, i) => (
                <span key={i} className="flex items-center gap-1">
                  <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
                  <button
                    onClick={() => goToBreadcrumb(i)}
                    className={`hover:underline ${
                      i === breadcrumbSegments.length - 1
                        ? "font-semibold"
                        : "text-muted-foreground"
                    }`}
                  >
                    {seg}
                  </button>
                </span>
              ))}
              <span className="text-xs text-muted-foreground ml-1">
                ({filtered.length + subfolders.length})
              </span>
            </div>
          </>
        )}

        <div className="ml-auto flex items-center gap-2 flex-wrap justify-end">
          {!planZustand.offen && planZustand.tabs.length > 0 && (
            <Button onClick={() => planViewer.zeigen()} variant="outline" className="h-9">
              <FileText className="h-4 w-4 mr-2" />
              Offene Pläne ({planZustand.tabs.length})
            </Button>
          )}
          {currentFolder !== "root" && folderMeta(currentFolder).klasse === "91-plaene" && plaeneDerBaustelle.length > 0 && (
            <Button
              onClick={alleOfflineSpeichern}
              variant="outline"
              className="h-9"
              disabled={!!offlineLaeuft}
              title="Alle Pläne dieser Baustelle auf diesem Gerät speichern — gehen dann auch ohne Netz (Menü → Pläne)"
            >
              <Download className="h-4 w-4 mr-2" />
              {offlineLaeuft
                ? `Offline speichern … ${offlineLaeuft.fertig}/${offlineLaeuft.gesamt}`
                : `Alle Pläne offline speichern (${plaeneDerBaustelle.length})`}
            </Button>
          )}
          {currentFolder === "fotos" || currentFolder === "root" ? (
            <Button onClick={triggerCamera} variant="default" className="h-9">
              <Camera className="h-4 w-4 mr-2" />
              Foto aufnehmen
            </Button>
          ) : null}
          {currentFolder !== "root" && (
            <>
              <Button
                onClick={() => {
                  setNewFolderName("");
                  setNewFolderOpen(true);
                }}
                variant="outline"
                className="h-9"
              >
                <FolderPlus className="h-4 w-4 mr-2" />
                Neuer Ordner
              </Button>
              <Button onClick={triggerUpload} variant="default" className="h-9">
                <Upload className="h-4 w-4 mr-2" />
                Hochladen
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Schnellzugriff: bei jeder Baustelle gleich, egal wie die Ordner heißen */}
      {currentFolder === "root" && schnellzugriff.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          {schnellzugriff.map((z) => (
            <button
              key={z.label}
              type="button"
              onClick={() => springeZu(z.key, z.sub)}
              className="rounded-lg border bg-card hover:bg-primary/5 hover:border-primary/40 p-3 flex flex-col items-center gap-1 text-sm font-medium transition"
            >
              <z.icon className="h-6 w-6 text-primary" />
              {z.label}
            </button>
          ))}
        </div>
      )}

      {currentFolder === "root" && (
        <div className="text-[11px] text-muted-foreground -mt-1 px-1">
          Klicke auf einen Ordner, um die Inhalte zu sehen — oder ziehe Dateien
          direkt auf einen Ordner. Auch{" "}
          <kbd className="px-1 py-0.5 rounded border bg-muted text-[10px]">Cmd/Strg+V</kbd>{" "}
          aus der Zwischenablage. Max. 50 MB pro Datei.
        </div>
      )}

      {/* Upload-Progress-Banner */}
      {uploading && (
        <div className="rounded-md border bg-primary/5 border-primary/20 px-3 py-2 flex items-center gap-2 text-xs">
          <Upload className="h-4 w-4 text-primary animate-pulse shrink-0" />
          <div className="flex-1 min-w-0">
            <div className="font-medium truncate">{uploading.name}</div>
            <div className="text-[10px] text-muted-foreground">
              Datei {uploading.idx} von {uploading.total} wird hochgeladen…
            </div>
          </div>
        </div>
      )}

      {/* Inhalt: Wurzel = Top-Level-Ordner-Liste, sonst = Subfolders + Datei-Grid */}
      {currentFolder === "root" ? (
        <Card>
          <CardContent className="p-0">
            {loading ? (
              <div className="p-6 text-center text-sm text-muted-foreground">
                Lädt…
              </div>
            ) : visibleFolders.length === 0 ? (
              <div className="p-6 text-center text-sm text-muted-foreground">
                Keine Ordner sichtbar für deine Rolle.
              </div>
            ) : (
              <ul className="divide-y">
                {visibleFolders.map((f) => {
                  const stats = folderStats[f.key] ?? { count: 0, latest: null };
                  return (
                    <FolderRow
                      key={f.key}
                      label={f.label}
                      count={stats.count}
                      latest={stats.latest}
                      onOpen={() => setCurrentFolder(f.key)}
                      onDrop={dropOnTopFolder(f.key)}
                      dragActive={dragOver}
                    />
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      ) : loading ? (
        <Card>
          <CardContent className="p-8 text-center text-sm text-muted-foreground">
            Lädt…
          </CardContent>
        </Card>
      ) : filtered.length === 0 && subfolders.length === 0 ? (
        <Card>
          <CardContent className="p-8 text-center space-y-2">
            <FolderOpen className="h-8 w-8 mx-auto text-muted-foreground opacity-50" />
            <div className="text-sm text-muted-foreground">
              Noch leer in {folderMeta(currentFolder).label}
              {currentSubpath ? ` / ${currentSubpath}` : ""}.
            </div>
            <div className="text-xs text-muted-foreground">
              Dateien oder ganze Ordner hierher ziehen, oder „Neuer Ordner" /
              „Hochladen" oben rechts.
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {subfolders.length > 0 && (
            <Card>
              <CardContent className="p-0">
                <ul className="divide-y">
                  {subfolders.map((name) => {
                    const st = subfolderStats[name] ?? { count: 0, latest: null };
                    return (
                      <FolderRow
                        key={name}
                        label={name}
                        count={st.count}
                        latest={st.latest}
                        onOpen={() => enterSubfolder(name)}
                        onDrop={dropOnSubfolder(name)}
                        dragActive={dragOver}
                      />
                    );
                  })}
                </ul>
              </CardContent>
            </Card>
          )}
          {filtered.length > 0 && (
            <>
              {/* Toolbar: Sortieren + Ansicht */}
              <div className="flex items-center gap-2 flex-wrap text-xs">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" className="h-8">
                      <ArrowUpDown className="h-3.5 w-3.5 mr-1.5" />
                      Sortieren:{" "}
                      {sortBy === "name"
                        ? "Name"
                        : sortBy === "size"
                          ? "Größe"
                          : sortBy === "type"
                            ? "Typ"
                            : "Datum"}
                      {sortDir === "asc" ? (
                        <ArrowUp className="h-3 w-3 ml-1" />
                      ) : (
                        <ArrowDown className="h-3 w-3 ml-1" />
                      )}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    <DropdownMenuLabel className="text-[10px] uppercase">Sortieren nach</DropdownMenuLabel>
                    {(["name", "date", "size", "type"] as const).map((k) => (
                      <DropdownMenuItem
                        key={k}
                        onSelect={() => setSortBy(k)}
                        className={sortBy === k ? "font-semibold" : ""}
                      >
                        {k === "name"
                          ? "Name"
                          : k === "date"
                            ? "Geändert"
                            : k === "size"
                              ? "Größe"
                              : "Typ"}
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => setSortDir("asc")} className={sortDir === "asc" ? "font-semibold" : ""}>
                      <ArrowUp className="h-3.5 w-3.5 mr-2" /> Aufsteigend
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setSortDir("desc")} className={sortDir === "desc" ? "font-semibold" : ""}>
                      <ArrowDown className="h-3.5 w-3.5 mr-2" /> Absteigend
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>

                <div className="ml-auto flex items-center rounded-md border h-8 p-0.5 bg-card">
                  <button
                    onClick={() => setViewMode("tiles")}
                    className={`px-2 h-7 rounded inline-flex items-center gap-1.5 transition ${
                      viewMode === "tiles" ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted"
                    }`}
                    aria-label="Kachel-Ansicht"
                    title="Kacheln"
                  >
                    <LayoutGrid className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => setViewMode("list")}
                    className={`px-2 h-7 rounded inline-flex items-center gap-1.5 transition ${
                      viewMode === "list" ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted"
                    }`}
                    aria-label="Listen-Ansicht"
                    title="Liste"
                  >
                    <ListIcon className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {selected.size > 0 && (
                <div className="sticky top-2 z-20 rounded-md border bg-primary/5 border-primary/30 px-3 py-2 flex items-center gap-2 flex-wrap">
                  <CheckSquare className="h-4 w-4 text-primary" />
                  <span className="text-sm font-medium">
                    {selected.size} ausgewählt
                  </span>
                  <span className="text-xs text-muted-foreground">
                    · {selectedDocs.length === 1
                      ? selectedDocs[0].dateiname
                      : `${selectedDocs.reduce((s, d) => s + (d.groesse ?? 0), 0) / 1024 < 1024
                          ? `${(selectedDocs.reduce((s, d) => s + (d.groesse ?? 0), 0) / 1024).toFixed(0)} KB`
                          : `${(selectedDocs.reduce((s, d) => s + (d.groesse ?? 0), 0) / 1024 / 1024).toFixed(1)} MB`}`}
                  </span>
                  <div className="ml-auto flex items-center gap-1.5 flex-wrap">
                    {selectedDocs.length === 1 && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8"
                        onClick={() => startRename(selectedDocs[0])}
                      >
                        <Pencil className="h-3.5 w-3.5 mr-1.5" /> Umbenennen
                      </Button>
                    )}
                    <Button size="sm" variant="outline" className="h-8" onClick={moveSelected}>
                      <FolderInput className="h-3.5 w-3.5 mr-1.5" /> Verschieben
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8"
                      onClick={async () => {
                        for (const d of selectedDocs) await herunterladen(d);
                      }}
                    >
                      <Download className="h-3.5 w-3.5 mr-1.5" /> Herunterladen
                    </Button>
                    <Button size="sm" variant="outline" className="h-8" onClick={sendSelected}>
                      <Mail className="h-3.5 w-3.5 mr-1.5" /> Per Mail
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 text-destructive border-destructive/40 hover:bg-destructive hover:text-destructive-foreground"
                      onClick={deleteSelected}
                    >
                      <Trash2 className="h-3.5 w-3.5 mr-1.5" /> Löschen
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8"
                      onClick={clearSelection}
                      aria-label="Auswahl aufheben"
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              )}
              {viewMode === "tiles" ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 sm:gap-3">
                  {filtered.map((d) => (
                    <FileCard
                      key={d.id}
                      d={d}
                      versandInfo={versand.get(d.id)}
                      isSelected={selected.has(d.id)}
                      isRenaming={renamingId === d.id}
                      renameValue={renameValue}
                      onRenameChange={setRenameValue}
                      onRenameCommit={commitRename}
                      onRenameCancel={cancelRename}
                      onOpen={() => open(d)}
                      onClick={(e) => klick(d, e)}
                      onDoubleClick={() => undefined}
                      onDelete={(e) => remove(d, e)}
                      onSend={(e) => sendOne(d, e)}
                      onDownload={(e) => herunterladen(d, e)}
                      onStartRename={() => startRename(d)}
                      onMove={() => {
                        if (!selected.has(d.id)) {
                          setSelected(new Set([d.id]));
                        }
                        setMoveItems(
                          selected.has(d.id) && selected.size > 1
                            ? filtered.filter((x) => selected.has(x.id))
                            : [d],
                        );
                      }}
                      onDragStart={(e) => handleFileDragStart(e, d)}
                    />
                  ))}
                </div>
              ) : (
                <FileListView
                  files={filtered}
                  versand={versand}
                  selected={selected}
                  renamingId={renamingId}
                  renameValue={renameValue}
                  onRenameChange={setRenameValue}
                  onRenameCommit={commitRename}
                  onRenameCancel={cancelRename}
                  onRowClick={(d, e) => klick(d, e)}
                  onRowDoubleClick={() => undefined}
                  onStartRename={(d) => startRename(d)}
                  onDelete={(d) => remove(d)}
                  onSend={(d) => sendOne(d)}
                  onDownload={(d) => herunterladen(d)}
                  onMove={(d) => {
                    if (!selected.has(d.id)) setSelected(new Set([d.id]));
                    setMoveItems(
                      selected.has(d.id) && selected.size > 1
                        ? filtered.filter((x) => selected.has(x.id))
                        : [d],
                    );
                  }}
                  onOpen={(d) => open(d)}
                  onDragStart={(d, e) => handleFileDragStart(e, d)}
                  sortBy={sortBy}
                  sortDir={sortDir}
                  onSort={(k) => {
                    if (sortBy === k) {
                      setSortDir(sortDir === "asc" ? "desc" : "asc");
                    } else {
                      setSortBy(k);
                      setSortDir("asc");
                    }
                  }}
                />
              )}
            </>
          )}
        </div>
      )}

      {/* Neuer-Ordner-Dialog */}
      <Dialog open={newFolderOpen} onOpenChange={setNewFolderOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Neuer Ordner</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Input
              autoFocus
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") createSubfolder();
              }}
              placeholder="Ordnername"
            />
            <p className="text-[11px] text-muted-foreground">
              Wird angelegt in:{" "}
              <strong>
                {folderMeta(currentFolder === "root" ? "92-sonstiges" : currentFolder).label}
                {currentSubpath ? ` / ${currentSubpath}` : ""}
              </strong>
            </p>
          </div>
          <DialogFooter className="flex-row gap-2">
            <Button
              variant="outline"
              onClick={() => setNewFolderOpen(false)}
              className="flex-1"
            >
              Abbrechen
            </Button>
            <Button onClick={createSubfolder} className="flex-1">
              Anlegen
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DocViewerDialog
        open={!!viewerItem}
        onOpenChange={(o) => {
          if (!o) {
            viewerAnfrage.current++;
            setViewerItem(null);
            setViewerDocId(null);
          }
        }}
        item={viewerItem}
        onVorher={blaetterBar ? () => blaettern(-1) : null}
        onWeiter={blaetterBar ? () => blaettern(1) : null}
        position={blaetterBar ? `${blaetterIndex + 1} / ${blaetterListe.length}` : null}
      />
      <DocSendDialog
        open={!!sendItems}
        onOpenChange={(o) => !o && setSendItems(null)}
        items={sendItems ?? []}
        // Nach dem Versenden neu laden — sonst bliebe das Kennzeichen
        // auf „Noch nicht versendet" stehen, obwohl die Mail raus ist.
        onSent={load}
      />

      {/* Verschieben-Dialog: Folder-Picker für die selektierten Dateien */}
      <Dialog open={!!moveItems} onOpenChange={(o) => !o && setMoveItems(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {moveItems?.length === 1
                ? `„${moveItems[0].dateiname}" verschieben`
                : `${moveItems?.length ?? 0} Dateien verschieben`}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-1 max-h-[50vh] overflow-y-auto">
            {visibleFolders.map((f) => (
              <button
                key={f.key}
                onClick={() => performMove(f.key, "")}
                disabled={
                  f.key === currentFolder && !currentSubpath
                }
                className="w-full text-left px-3 py-2.5 rounded-md hover:bg-primary/10 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-3 transition"
              >
                <Folder
                  className="h-5 w-5 shrink-0"
                  style={{ color: FOLDER_COLOR }}
                  fill={FOLDER_COLOR}
                  fillOpacity={0.25}
                />
                <span className="text-sm font-medium flex-1">{f.label}</span>
                {f.key === currentFolder && !currentSubpath && (
                  <span className="text-[10px] text-muted-foreground">aktueller Ordner</span>
                )}
              </button>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMoveItems(null)} className="w-full">
              Abbrechen
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function FolderRow({
  label,
  count,
  latest,
  onOpen,
  onDrop,
  dragActive = false,
}: {
  label: string;
  count: number;
  latest: string | null;
  onOpen: () => void;
  onDrop: (e: React.DragEvent) => void;
  /** Wenn true: irgendwo im Wrapper läuft gerade ein File-Drag; die
   *  Zeile bekommt einen subtilen Akzent, damit sie klar als Drop-Ziel
   *  erkennbar ist. */
  dragActive?: boolean;
}) {
  const [hover, setHover] = useState(false);
  return (
    <li
      onClick={onOpen}
      onDragOver={(e) => {
        const t = e.dataTransfer?.types;
        const isExt = t?.includes("Files");
        const isInt = t?.includes("application/x-willroider-files");
        if (isExt || isInt) {
          e.preventDefault();
          e.stopPropagation();
          if (e.dataTransfer) e.dataTransfer.dropEffect = isInt ? "move" : "copy";
          setHover(true);
        }
      }}
      onDragLeave={() => setHover(false)}
      onDrop={(e) => {
        setHover(false);
        onDrop(e);
      }}
      className={`flex items-center gap-3 px-3 sm:px-4 py-2.5 cursor-pointer transition relative ${
        hover
          ? "bg-primary/15 ring-2 ring-primary"
          : dragActive
            ? "bg-primary/[0.04] ring-1 ring-primary/30"
            : "hover:bg-muted/50"
      }`}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <Folder
        className="h-5 w-5 shrink-0"
        style={{ color: FOLDER_COLOR }}
        fill={FOLDER_COLOR}
        fillOpacity={0.25}
      />
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium truncate">{label}</div>
        <div className="text-[11px] text-muted-foreground">
          {count === 0
            ? "leer"
            : `${count} Datei${count > 1 ? "en" : ""}${
                latest ? ` · zuletzt ${new Date(latest).toLocaleDateString("de-AT")}` : ""
              }`}
        </div>
      </div>
      <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
    </li>
  );
}

interface FileCardProps {
  d: Dokument;
  isSelected: boolean;
  isRenaming: boolean;
  renameValue: string;
  onRenameChange: (v: string) => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
  onOpen: () => void;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
  onDelete: (e: React.MouseEvent) => void;
  onSend: (e: React.MouseEvent) => void;
  onDownload: (e: React.MouseEvent) => void;
  onStartRename: () => void;
  onMove: () => void;
  onDragStart: (e: React.DragEvent) => void;
  /** Letzter Mailversand — undefined = noch nie versendet. */
  versandInfo?: VersandInfo;
}

function FileCard({
  d,
  isSelected,
  isRenaming,
  renameValue,
  onRenameChange,
  onRenameCommit,
  onRenameCancel,
  onOpen,
  onClick,
  onDoubleClick,
  onDelete,
  onSend,
  onDownload,
  onStartRename,
  onMove,
  onDragStart,
  versandInfo,
}: FileCardProps) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          draggable={!isRenaming}
          onDragStart={onDragStart}
          className={`group relative rounded-md border overflow-hidden transition-all cursor-pointer ${
            isSelected
              ? "border-primary ring-2 ring-primary/40 bg-primary/5"
              : "bg-card hover:shadow-md hover:border-primary/40"
          }`}
          onClick={(e) => {
            if (isRenaming) return;
            onClick(e);
          }}
          onDoubleClick={() => {
            if (isRenaming) return;
            onDoubleClick();
          }}
        >
          {/* Visual */}
          <div className="aspect-square bg-muted relative">
            <Thumbnail
              bucket="baustellen"
              storagePath={d.storage_path}
              dateiname={d.dateiname}
              mimetype={d.mimetype}
            />
            {/* Selection-Checkbox-Overlay (immer sichtbar bei Selektion, sonst on-hover) */}
            <div
              className={`absolute top-1.5 left-1.5 transition-opacity ${
                isSelected ? "opacity-100" : "sm:opacity-0 sm:group-hover:opacity-100 opacity-100 [@media(hover:none)]:opacity-100"
              }`}
              onClick={(e) => {
                e.stopPropagation();
                // Kästchen wählt zusätzlich aus (wie Strg+Klick) — ein
                // einfacher Klick auf die Kachel öffnet die Datei.
                onClick({ ctrlKey: true } as React.MouseEvent);
              }}
            >
              <Checkbox
                checked={isSelected}
                className="bg-background/95 border-primary"
                aria-label={`${d.dateiname} auswählen`}
              />
            </div>
          </div>
          {/* Meta */}
          <div className="p-2">
            {isRenaming ? (
              <input
                autoFocus
                value={renameValue}
                onChange={(e) => onRenameChange(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") onRenameCommit();
                  else if (e.key === "Escape") onRenameCancel();
                }}
                onBlur={onRenameCommit}
                className="w-full text-xs font-medium border rounded px-1 py-0.5 bg-background"
              />
            ) : (
              <div className="text-xs font-medium truncate">{d.dateiname}</div>
            )}
            <div className="text-[10px] text-muted-foreground">
              {new Date(d.created_at).toLocaleDateString("de-AT")}
              {d.groesse ? ` · ${(d.groesse / 1024).toFixed(0)} KB` : ""}
            </div>
            {/* Aus SharePoint gespiegelt — hier nur zum Ansehen. */}
            {istSharePointId(d.id) ? (
              <div
                className="mt-1 inline-flex items-center gap-1 rounded-full bg-sky-50 border border-sky-200 px-1.5 py-0.5 text-[9px] font-medium text-sky-800 max-w-full"
                title={d.notizen ?? "Liegt in SharePoint"}
              >
                <Cloud className="h-2.5 w-2.5 shrink-0" />
                <span className="truncate">SharePoint</span>
              </div>
            ) : versandInfo ? (
              <div
                className="mt-1 inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[9px] font-medium text-emerald-800 max-w-full"
                title={`Versendet am ${new Date(versandInfo.am).toLocaleString("de-AT")} an ${versandInfo.an}${versandInfo.anzahl > 1 ? ` · insgesamt ${versandInfo.anzahl}×` : ""}`}
              >
                <MailCheck className="h-2.5 w-2.5 shrink-0" />
                <span className="truncate">
                  Versendet{" "}
                  {new Date(versandInfo.am).toLocaleDateString("de-AT", {
                    day: "2-digit",
                    month: "2-digit",
                  })}
                  {versandInfo.anzahl > 1 ? ` (${versandInfo.anzahl}×)` : ""}
                </span>
              </div>
            ) : d.created_at >= VERSAND_AB ? (
              <div className="mt-1 inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[9px] font-medium text-amber-800">
                <MailWarning className="h-2.5 w-2.5 shrink-0" />
                Noch nicht versendet
              </div>
            ) : (
              // Vor Einführung des Nachweises hochgeladen — hier ist schlicht
              // nicht bekannt, ob die Mail raus ist. „Noch nicht versendet"
              // wäre an dieser Stelle eine Falschaussage.
              <div className="mt-1 inline-flex items-center gap-1 rounded-full bg-muted border px-1.5 py-0.5 text-[9px] font-medium text-muted-foreground">
                Versand unbekannt
              </div>
            )}
          </div>
          {/* Quick-Actions (on hover, NICHT bei Selektion sichtbar) */}
          {!isSelected && !isRenaming && (
            <div className="absolute top-1.5 right-1.5 flex gap-1 sm:opacity-0 sm:group-hover:opacity-100 opacity-100 transition">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onOpen();
                }}
                className="bg-background/90 hover:bg-primary hover:text-primary-foreground rounded p-1.5 shadow"
                aria-label="Öffnen"
                title="Öffnen"
              >
                <Eye className="h-4 w-4" />
              </button>
              <button
                onClick={onDownload}
                className="bg-background/90 hover:bg-primary hover:text-primary-foreground rounded p-1.5 shadow"
                aria-label="Herunterladen"
                title="Herunterladen"
              >
                <Download className="h-4 w-4" />
              </button>
              {!istSharePointId(d.id) && (
                <>
                  <button
                    onClick={onSend}
                    className="bg-background/90 hover:bg-primary hover:text-primary-foreground rounded p-1.5 shadow"
                    aria-label="Per Mail senden"
                    title="Per Mail senden"
                  >
                    <Mail className="h-4 w-4" />
                  </button>
                  <button
                    onClick={onDelete}
                    className="bg-background/90 hover:bg-destructive hover:text-white rounded p-1.5 shadow"
                    aria-label="Löschen"
                    title="Löschen"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        <ContextMenuItem onSelect={onOpen}>
          <Eye className="h-3.5 w-3.5 mr-2" /> Öffnen
        </ContextMenuItem>
        <ContextMenuItem onSelect={onDownload as any}>
          <Download className="h-3.5 w-3.5 mr-2" /> Herunterladen
        </ContextMenuItem>
        {istSharePointId(d.id) ? (
          <ContextMenuItem disabled className="text-[11px]">
            <Cloud className="h-3.5 w-3.5 mr-2" /> Liegt in SharePoint
          </ContextMenuItem>
        ) : (
          <>
            <ContextMenuItem onSelect={onSend as any}>
              <Mail className="h-3.5 w-3.5 mr-2" /> Per Mail senden
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={onStartRename}>
              <Pencil className="h-3.5 w-3.5 mr-2" /> Umbenennen
            </ContextMenuItem>
            <ContextMenuItem onSelect={onMove}>
              <FolderInput className="h-3.5 w-3.5 mr-2" /> Verschieben …
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem
              onSelect={onDelete as any}
              className="text-destructive focus:text-destructive"
            >
              <Trash2 className="h-3.5 w-3.5 mr-2" /> Löschen
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** Tabellarische („Details-")Ansicht — wie Windows-Explorer List/Details.
 *  Sortier-Klick auf Spaltenkopf, Multi-Select, Inline-Rename,
 *  Rechtsklick-Menü pro Zeile. */
type SortKeyDoc = "name" | "date" | "size" | "type";
function FileListView({
  files,
  selected,
  renamingId,
  renameValue,
  onRenameChange,
  onRenameCommit,
  onRenameCancel,
  onRowClick,
  onRowDoubleClick,
  onStartRename,
  onDelete,
  onSend,
  onDownload,
  onMove,
  onOpen,
  onDragStart,
  sortBy,
  sortDir,
  onSort,
  versand,
}: {
  files: Dokument[];
  /** dokument_id → letzter Versand; undefined = nie versendet. */
  versand?: Map<string, VersandInfo>;
  selected: Set<string>;
  renamingId: string | null;
  renameValue: string;
  onRenameChange: (v: string) => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
  onRowClick: (d: Dokument, e: React.MouseEvent) => void;
  onRowDoubleClick: (d: Dokument) => void;
  onStartRename: (d: Dokument) => void;
  onDelete: (d: Dokument) => void;
  onSend: (d: Dokument) => void;
  onDownload: (d: Dokument) => void;
  onMove: (d: Dokument) => void;
  onOpen: (d: Dokument) => void;
  onDragStart: (d: Dokument, e: React.DragEvent) => void;
  sortBy: SortKeyDoc;
  sortDir: "asc" | "desc";
  onSort: (k: SortKeyDoc) => void;
}) {
  const SortIcon = ({ k }: { k: SortKeyDoc }) =>
    sortBy === k ? (
      sortDir === "asc" ? (
        <ArrowUp className="h-3 w-3 inline ml-1" />
      ) : (
        <ArrowDown className="h-3 w-3 inline ml-1" />
      )
    ) : (
      <span className="inline-block w-3 ml-1" />
    );
  return (
    <div className="rounded-md border bg-card overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-muted/40 border-b text-[11px] uppercase tracking-wide text-muted-foreground">
          <tr>
            <th className="w-8 px-2 py-2"></th>
            <th className="w-10 px-1 py-2"></th>
            <th
              className="text-left px-2 py-2 font-medium cursor-pointer hover:text-foreground"
              onClick={() => onSort("name")}
            >
              Name <SortIcon k="name" />
            </th>
            <th
              className="text-left px-2 py-2 font-medium cursor-pointer hover:text-foreground hidden sm:table-cell w-32"
              onClick={() => onSort("date")}
            >
              Geändert <SortIcon k="date" />
            </th>
            <th
              className="text-right px-2 py-2 font-medium cursor-pointer hover:text-foreground hidden sm:table-cell w-24"
              onClick={() => onSort("size")}
            >
              Größe <SortIcon k="size" />
            </th>
            <th
              className="text-left px-2 py-2 font-medium cursor-pointer hover:text-foreground hidden md:table-cell w-20"
              onClick={() => onSort("type")}
            >
              Typ <SortIcon k="type" />
            </th>
            <th className="w-10 px-1 py-2"></th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {files.map((d) => {
            const ext = (d.dateiname.split(".").pop() ?? "").toUpperCase();
            const isSel = selected.has(d.id);
            const isRen = renamingId === d.id;
            return (
              <ContextMenu key={d.id}>
                <ContextMenuTrigger asChild>
                  <tr
                    draggable={!isRen}
                    onDragStart={(e) => onDragStart(d, e)}
                    onClick={(e) => {
                      if (isRen) return;
                      onRowClick(d, e);
                    }}
                    onDoubleClick={() => {
                      if (isRen) return;
                      onRowDoubleClick(d);
                    }}
                    className={`cursor-pointer transition ${
                      isSel
                        ? "bg-primary/10 hover:bg-primary/15"
                        : "hover:bg-muted/40"
                    }`}
                  >
                    <td
                      className="px-2 py-1.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Checkbox
                        checked={isSel}
                        onCheckedChange={() =>
                          onRowClick(d, { ctrlKey: true } as React.MouseEvent)
                        }
                        aria-label={`${d.dateiname} auswählen`}
                      />
                    </td>
                    <td className="px-1 py-1.5">
                      <div className="h-8 w-8 rounded bg-muted overflow-hidden flex items-center justify-center relative">
                        <Thumbnail
                          bucket="baustellen"
                          storagePath={d.storage_path}
                          dateiname={d.dateiname}
                          mimetype={d.mimetype}
                        />
                      </div>
                    </td>
                    <td className="px-2 py-1.5">
                      {isRen ? (
                        <input
                          autoFocus
                          value={renameValue}
                          onChange={(e) => onRenameChange(e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter") onRenameCommit();
                            else if (e.key === "Escape") onRenameCancel();
                          }}
                          onBlur={onRenameCommit}
                          className="w-full text-sm border rounded px-1 py-0.5 bg-background"
                        />
                      ) : (
                        <span className="font-medium inline-flex items-center gap-1.5 flex-wrap">
                          {d.dateiname}
                          {/* Versand-Status auch hier — sonst zeigt die
                              Listen-Ansicht weniger als die Kachel-Ansicht. */}
                          {istSharePointId(d.id) ? (
                            <span
                              className="inline-flex items-center gap-1 rounded-full bg-sky-50 border border-sky-200 px-1.5 py-0.5 text-[9px] font-medium text-sky-800"
                              title={d.notizen ?? "Liegt in SharePoint"}
                            >
                              <Cloud className="h-2.5 w-2.5" />
                              SharePoint
                            </span>
                          ) : versand?.get(d.id) ? (
                            <span
                              className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[9px] font-medium text-emerald-800"
                              title={`Versendet am ${new Date(versand.get(d.id)!.am).toLocaleString("de-AT")} an ${versand.get(d.id)!.an}`}
                            >
                              <MailCheck className="h-2.5 w-2.5" />
                              Versendet
                            </span>
                          ) : d.created_at >= VERSAND_AB ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[9px] font-medium text-amber-800">
                              <MailWarning className="h-2.5 w-2.5" />
                              Offen
                            </span>
                          ) : null}
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-1.5 hidden sm:table-cell text-xs text-muted-foreground tabular-nums">
                      {new Date(d.created_at).toLocaleDateString("de-AT")}
                    </td>
                    <td className="px-2 py-1.5 hidden sm:table-cell text-xs text-right tabular-nums">
                      {d.groesse
                        ? d.groesse < 1024 * 1024
                          ? `${(d.groesse / 1024).toFixed(0)} KB`
                          : `${(d.groesse / 1024 / 1024).toFixed(1)} MB`
                        : "—"}
                    </td>
                    <td className="px-2 py-1.5 hidden md:table-cell text-[10px] uppercase font-bold tracking-wider text-muted-foreground">
                      {ext.slice(0, 5)}
                    </td>
                    <td
                      className="px-1 py-1.5 text-right"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            className="h-7 w-7 rounded hover:bg-muted inline-flex items-center justify-center"
                            aria-label="Aktionen"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => onOpen(d)}>
                            <Eye className="h-3.5 w-3.5 mr-2" /> Öffnen
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => onDownload(d)}>
                            <Download className="h-3.5 w-3.5 mr-2" /> Herunterladen
                          </DropdownMenuItem>
                          {istSharePointId(d.id) ? (
                            <DropdownMenuItem disabled className="text-[11px]">
                              <Cloud className="h-3.5 w-3.5 mr-2" /> Liegt in SharePoint
                            </DropdownMenuItem>
                          ) : (
                            <>
                              <DropdownMenuItem onSelect={() => onSend(d)}>
                                <Mail className="h-3.5 w-3.5 mr-2" /> Per Mail
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem onSelect={() => onStartRename(d)}>
                                <Pencil className="h-3.5 w-3.5 mr-2" /> Umbenennen
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => onMove(d)}>
                                <FolderInput className="h-3.5 w-3.5 mr-2" /> Verschieben …
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                onSelect={() => onDelete(d)}
                                className="text-destructive"
                              >
                                <Trash2 className="h-3.5 w-3.5 mr-2" /> Löschen
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </td>
                  </tr>
                </ContextMenuTrigger>
                <ContextMenuContent className="w-48">
                  <ContextMenuItem onSelect={() => onOpen(d)}>
                    <Eye className="h-3.5 w-3.5 mr-2" /> Öffnen
                  </ContextMenuItem>
                  <ContextMenuItem onSelect={() => onDownload(d)}>
                    <Download className="h-3.5 w-3.5 mr-2" /> Herunterladen
                  </ContextMenuItem>
                  {istSharePointId(d.id) ? (
                    <ContextMenuItem disabled className="text-[11px]">
                      <Cloud className="h-3.5 w-3.5 mr-2" /> Liegt in SharePoint
                    </ContextMenuItem>
                  ) : (
                    <>
                      <ContextMenuItem onSelect={() => onSend(d)}>
                        <Mail className="h-3.5 w-3.5 mr-2" /> Per Mail senden
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem onSelect={() => onStartRename(d)}>
                        <Pencil className="h-3.5 w-3.5 mr-2" /> Umbenennen
                      </ContextMenuItem>
                      <ContextMenuItem onSelect={() => onMove(d)}>
                        <FolderInput className="h-3.5 w-3.5 mr-2" /> Verschieben …
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        onSelect={() => onDelete(d)}
                        className="text-destructive focus:text-destructive"
                      >
                        <Trash2 className="h-3.5 w-3.5 mr-2" /> Löschen
                      </ContextMenuItem>
                    </>
                  )}
                </ContextMenuContent>
              </ContextMenu>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
