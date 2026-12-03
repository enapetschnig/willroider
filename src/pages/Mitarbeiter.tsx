import { useEffect, useState } from "react";
import { useSearchParams, Link } from "react-router-dom";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { normalizeAtPhone } from "@/lib/phone";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { CheckCircle2, XCircle, Plus, Edit, Trash2, AlertTriangle, UserPlus, CalendarDays, ShieldCheck } from "lucide-react";
import { MitarbeiterRechteDialog } from "@/components/admin/MitarbeiterRechteDialog";
import type { Database, AppRole } from "@/integrations/supabase/types";
import {
  BAUSTELLEN_ORDNER,
  DEFAULT_VISIBILITY,
  type OrdnerKey,
  type Visibility,
} from "@/lib/baustellenOrdner";
import { NewMitarbeiterDialog, type CredentialsResult } from "@/components/admin/NewMitarbeiterDialog";
import { findeDoppelkonto } from "@/lib/doppelkonto";
import { LeasingPersonalTab } from "@/components/admin/LeasingPersonalTab";
import { CredentialsResultDialog } from "@/components/admin/CredentialsResultDialog";
import {
  useZulagenTypen,
  useMitarbeiterZulagen,
  useMitarbeiterZulagenMutation,
} from "@/hooks/useStammdatenStunden";

function MaZulagenSection({ mitarbeiterId }: { mitarbeiterId: string }) {
  const { toast } = useToast();
  const { data: alleZulagen = [] } = useZulagenTypen({ onlyActive: true });
  const { data: erlaubt = [] } = useMitarbeiterZulagen(mitarbeiterId);
  const mut = useMitarbeiterZulagenMutation();
  const erlaubtSet = new Set(erlaubt);

  const toggle = async (zulageId: string) => {
    const next = new Set(erlaubt);
    if (next.has(zulageId)) next.delete(zulageId);
    else next.add(zulageId);
    try {
      await mut.mutateAsync({
        mitarbeiter_id: mitarbeiterId,
        zulagen_typ_ids: Array.from(next),
      });
    } catch (e) {
      toast({ variant: "destructive", title: "Fehler", description: (e as Error).message });
    }
  };

  if (alleZulagen.length === 0) {
    return (
      <section className="space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">
          Erlaubte Zulagen
        </h3>
        <div className="text-xs text-muted-foreground italic">
          Keine Zulagen konfiguriert. Im Admin → Stunden-Stammdaten anlegen.
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">
        Erlaubte Zulagen
      </h3>
      <p className="text-[11px] text-muted-foreground -mt-1">
        Welche Zulagen darf dieser Mitarbeiter in der Stundenerfassung auswählen? Keine
        angehakt = alle. Die Vorarbeiterzulage gibt es nur, wenn sie hier angehakt ist.
      </p>
      <div className="flex flex-wrap gap-1.5">
        {alleZulagen.map((z) => {
          const active = erlaubtSet.has(z.id);
          return (
            <button
              key={z.id}
              type="button"
              onClick={() => toggle(z.id)}
              className={`text-xs px-2.5 py-1.5 rounded-full border transition ${
                active
                  ? "bg-primary/10 border-primary text-primary"
                  : "bg-background border-border text-muted-foreground hover:bg-muted"
              }`}
            >
              {z.bezeichnung}
            </button>
          );
        })}
      </div>
    </section>
  );
}

type Profile = Database["public"]["Tables"]["profiles"]["Row"];
type Partie = Database["public"]["Tables"]["partien"]["Row"];

/** Rollen kommen dynamisch aus der rollen-Tabelle — damit erscheinen auch
 *  selbst angelegte Rollen und Umbenennungen sofort im Dropdown. */
type RolleRow = {
  id: string;
  schluessel: string;
  bezeichnung: string;
  legacy_enum: AppRole | null;
  sort_order: number | null;
};

export default function Mitarbeiter() {
  const { toast } = useToast();
  const { hasPermission, user: currentUser } = useAuth();
  const canManageRights = hasPermission("system.manage_permissions");
  const [rechteFuer, setRechteFuer] = useState<Profile | null>(null);
  const canDeleteMa = hasPermission("mitarbeiter.delete");
  // Freischalten / Archivieren nur mit „Mitarbeiter bearbeiten" (Maurer,
  // Pließnig) — nicht das Büro (Wunsch E. Winkler, 19.10.2026). Die
  // Datenbank prüft dasselbe (profiles_freischalten_pruefen).
  const darfMaBearbeiten = hasPermission("mitarbeiter.edit");
  const [params, setParams] = useSearchParams();
  // WICHTIG: eigener Parameter "sub" — NICHT "tab", der gehört der äußeren
  // Verwaltung (/admin?tab=…). Die Kollision machte beim Klick auf "Partien"
  // die URL zu /admin?tab=partien → unbekannter Verwaltungs-Reiter → leere
  // Seite ("weißer Bildschirm").
  const subParam = params.get("sub") ?? params.get("tab"); // tab: Alt-Links
  const initialTab =
    subParam === "partien"
      ? "partien"
      : subParam === "ordner"
        ? "ordner"
        : subParam === "leasing"
          ? "leasing"
          : "mitarbeiter";
  const [tab, setTab] = useState(initialTab);

  const onTabChange = (v: string) => {
    setTab(v);
    const next = new URLSearchParams(params);
    if (v === "mitarbeiter") next.delete("sub");
    else next.set("sub", v);
    setParams(next, { replace: true });
  };
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [partien, setPartien] = useState<Partie[]>([]);
  const [rollenListe, setRollenListe] = useState<RolleRow[]>([]);
  /** user_id → rollen.id (Quelle der Wahrheit für Berechtigungen). */
  const [roles, setRoles] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<Profile | null>(null);
  /**
   * Womit sich die Person derzeit anmeldet (aus auth.users). Der Dialog
   * zeigte das bisher nicht — die Häkchen „auch als Anmeldenummer/-Adresse"
   * waren nach jedem Öffnen leer, obwohl die Nummer längst die Anmeldenummer
   * war. Johannes hielt sie am 16.09. für verschwunden.
   */
  const [anmeldung, setAnmeldung] = useState<{ telefon: string | null; email: string | null } | null>(null);
  const [telefonLoginHaken, setTelefonLoginHaken] = useState(false);
  const [emailLoginHaken, setEmailLoginHaken] = useState(false);
  /** Nummern nur über ihre Ziffern vergleichen — Profile sind unterschiedlich formatiert. */
  const ziffern = (s: unknown) => String(s ?? "").replace(/\D/g, "");
  // Archiv: Deaktivierte verschwinden aus der Hauptliste und lassen sich
  // dort mit einem Klick wiederherstellen.
  // „Jetzt freischalten" im Dashboard → /mitarbeiter?neu=1: nur die neuen
  // Anmeldungen, nicht die ganze Liste (Wunsch J. Maurer, 19.10.2026).
  const [nurNeue, setNurNeue] = useState(() => params.get("neu") === "1");
  const [zeigeArchiv, setZeigeArchiv] = useState(() => params.get("neu") === "1");
  // ACHTUNG Reihenfolge: erst NACH profiles, nurNeue und zeigeArchiv
  // berechnen. Vorher stand das direkt unter profiles — beim Anzeigen lief
  // filter() sofort und griff auf das noch nicht angelegte zeigeArchiv zu
  // („Cannot access … before initialization", Absturz 19.10. J. Maurer).
  const istNeueAnmeldung = (p: Profile) => !p.is_active && (p as any).je_freigeschaltet === false;
  // Leasing Personal hat einen eigenen Reiter (Kundenwunsch 20.10.2026).
  const istLeasing = (p: Profile) => (p as any).zeiterfassung_typ === "leasing";
  const stammProfiles = profiles.filter((p) => !istLeasing(p));
  const leasingProfiles = profiles.filter(istLeasing);
  const listeProfiles = stammProfiles.filter(
    (p) => p.is_active !== zeigeArchiv && (!nurNeue || istNeueAnmeldung(p)),
  );
  /** Hinweis, wenn es die neue Anmeldung schon als aktiven Mitarbeiter gibt. */
  const doppelVon = (p: Profile) =>
    istNeueAnmeldung(p) ? findeDoppelkonto(p as any, profiles.filter((x) => x.is_active) as any[]) : null;
  /** Schalter „Bauleiter" — steuert, ob das Farbfeld überhaupt erscheint. */
  const [istBauleiter, setIstBauleiter] = useState(false);
  const [editingSensitive, setEditingSensitive] = useState<
    Database["public"]["Tables"]["profiles_sensitive"]["Row"] | null
  >(null);
  const [editingPartie, setEditingPartie] = useState<Partial<Partie> | null>(null);
  const [assignToPartie, setAssignToPartie] = useState<Partie | null>(null);
  const [deletingProfile, setDeletingProfile] = useState<Profile | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState<string>("");
  const [deleting, setDeleting] = useState<boolean>(false);
  const [newOpen, setNewOpen] = useState<boolean>(false);
  const [credentials, setCredentials] = useState<CredentialsResult | null>(null);

  const load = async () => {
    const [profRes, partRes, roleRes, rollenRes] = await Promise.all([
      supabase.from("profiles").select("*").order("nachname"),
      supabase.from("partien").select("*").order("name"),
      supabase.from("user_roles").select("user_id, role, rolle_id"),
      supabase
        .from("rollen" as any)
        .select("id, schluessel, bezeichnung, legacy_enum, sort_order")
        .order("sort_order"),
    ]);
    setProfiles((profRes.data as Profile[]) ?? []);
    setPartien((partRes.data as Partie[]) ?? []);
    const rollen = (rollenRes.data as unknown as RolleRow[]) ?? [];
    setRollenListe(rollen);
    // user → rolle_id; Alt-Zeilen ohne rolle_id über das legacy-Enum auflösen.
    const byEnum = new Map(rollen.filter((r) => r.legacy_enum).map((r) => [r.legacy_enum, r.id]));
    const map: Record<string, string> = {};
    (roleRes.data ?? []).forEach((r: any) => {
      const rid = r.rolle_id ?? byEnum.get(r.role);
      if (rid) map[r.user_id] = rid;
    });
    setRoles(map);
  };

  /** Fallback fürs Dropdown, wenn ein User (noch) keine Rolle hat. */
  const mitarbeiterRolleId =
    rollenListe.find((r) => r.schluessel === "mitarbeiter")?.id ?? "";

  useEffect(() => {
    load();
    // Realtime: bei jeder Mutation an profiles oder partien neu laden
    const ch = supabase
      .channel("mitarbeiter-liste")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "profiles" },
        () => load(),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "partien" },
        () => load(),
      )
      .subscribe();
    return () => {
      supabase.removeChannel(ch);
    };
  }, []);

  const openEdit = async (p: Profile) => {
    setEditing(p);
    setIstBauleiter(!!p.ist_bauleiter);
    setEditingSensitive(null);
    setAnmeldung(null);
    setTelefonLoginHaken(false);
    setEmailLoginHaken(false);
    // Sensitive-Daten und Anmeldedaten parallel laden — RLS bzw. die
    // Funktion lassen nur Verwaltung/Bauleitung durch.
    const [{ data }, { data: anm }] = await Promise.all([
      supabase.from("profiles_sensitive").select("*").eq("profile_id", p.id).maybeSingle(),
      (supabase as any).rpc("anmeldedaten", { p_profile: p.id }),
    ]);
    setEditingSensitive(data ?? null);
    const zeile = Array.isArray(anm) ? anm[0] : anm;
    const login = {
      telefon: (zeile?.login_telefon as string | null) ?? null,
      email: (zeile?.login_email as string | null) ?? null,
    };
    setAnmeldung(login);
    // Häkchen so vorbelegen, wie es tatsächlich ist.
    setTelefonLoginHaken(!!login.telefon && !!p.telefon && ziffern(login.telefon) === ziffern(p.telefon));
    setEmailLoginHaken(
      !!login.email && !!p.email && login.email.toLowerCase() === p.email.toLowerCase(),
    );
  };

  const closeEdit = () => {
    setEditing(null);
    setEditingSensitive(null);
    setAnmeldung(null);
  };

  const toggleActive = async (p: Profile) => {
    // Beim Freischalten das je_freigeschaltet-Flag setzen — danach gilt
    // die Person nie mehr als "neue Anmeldung" (auch nach Deaktivieren).
    const patch: Record<string, unknown> = { is_active: !p.is_active };
    if (!p.is_active) patch.je_freigeschaltet = true;
    const { error } = await supabase
      .from("profiles")
      .update(patch)
      .eq("id", p.id);
    if (error) {
      toast({ variant: "destructive", title: "Fehler", description: error.message });
    } else {
      toast({
        title: !p.is_active
          ? p.je_freigeschaltet
            ? "Mitarbeiter wiederhergestellt"
            : "Mitarbeiter freigeschaltet"
          : "Mitarbeiter ins Archiv verschoben",
        description: p.is_active
          ? "Er erscheint in keiner Liste mehr und kann jederzeit wiederhergestellt werden."
          : undefined,
      });
      load();
    }
  };

  /** Freischalten — bei einer erkannten Doppel-Anmeldung erst nachfragen. */
  const freischaltenOderFragen = (p: Profile) => {
    const d = doppelVon(p);
    if (
      d &&
      !window.confirm(
        `${p.vorname} ${p.nachname} gibt es schon als „${d.vorname} ${d.nachname}“. Wenn du freischaltest, steht die Person doppelt drin.\n\nTrotzdem freischalten?`,
      )
    )
      return;
    toggleActive(p);
  };

  /**
   * Doppelte Anmeldung mit dem bestehenden Konto zusammenführen (Christoph,
   * 19.10.2026, Fall Fischer): Das bestehende Konto behält alle Stunden und
   * Daten. Hat es nur eine Platzhalter-Adresse (…@willroider.invalid), wird
   * die E-Mail der doppelten Anmeldung dort als zusätzliche Anmeldung
   * eingetragen — Handynummer und Passwort bleiben, wie sie sind. Danach
   * wird die doppelte (nie freigeschaltete, datenlose) Anmeldung gelöscht.
   */
  const zusammenfuehren = async (p: Profile) => {
    const d = doppelVon(p);
    if (!d) return;
    const neueMail = (p.email ?? "").trim().toLowerCase();
    const platzhalter = !d.email || /@willroider\.invalid$/i.test(d.email);
    // Leasing Personal bekommt nie einen Anmeldeweg.
    const mailUebernehmen = platzhalter && !!neueMail && (d as any).zeiterfassung_typ !== "leasing";
    if (
      !window.confirm(
        `„${p.vorname} ${p.nachname}“ mit dem bestehenden Konto „${d.vorname} ${d.nachname}“ zusammenführen?\n\n` +
          `• Das bestehende Konto bleibt mit allen Stunden und Daten.\n` +
          (mailUebernehmen ? `• ${neueMail} wird dort als zusätzliche Anmeldung eingetragen (Handynummer bleibt).\n` : "") +
          `• Die doppelte Anmeldung wird gelöscht.`,
      )
    )
      return;
    const { error } = await (supabase as any).rpc("doppelte_anmeldung_entfernen", { _user_id: p.id });
    if (error) {
      toast({ variant: "destructive", title: "Nicht zusammengeführt", description: error.message });
      return;
    }
    if (mailUebernehmen) {
      const { data, error: e2 } = await supabase.functions.invoke("admin-update-email", {
        body: { profile_id: d.id, email: neueMail, auch_login: true },
      });
      if (e2 || (data as any)?.error) {
        toast({
          variant: "destructive",
          title: "Doppelte Anmeldung gelöscht, E-Mail nicht übernommen",
          description: `${(data as any)?.error ?? e2?.message ?? ""} — bitte bei ${d.vorname} ${d.nachname} im Bearbeiten-Dialog eintragen.`,
        });
        load();
        return;
      }
    }
    toast({
      title: "Zusammengeführt",
      description: mailUebernehmen
        ? `${d.vorname} ${d.nachname} meldet sich jetzt mit Handynummer oder ${neueMail} an.`
        : `${d.vorname} ${d.nachname} meldet sich mit dem bestehenden Konto an.`,
    });
    load();
  };

  const openDelete = (p: Profile) => {
    setDeletingProfile(p);
    setDeleteConfirmText("");
  };

  const confirmDelete = async () => {
    if (deleting) return; // Doppelklick-Schutz
    const p = deletingProfile;
    if (!p) return;
    const expected = (p.nachname || `${p.vorname} ${p.nachname}`.trim() || p.email || "")
      .toString()
      .trim();
    if (deleteConfirmText.trim() !== expected) {
      toast({
        variant: "destructive",
        title: "Bestätigung stimmt nicht",
        description: `Eingabe muss exakt "${expected}" lauten.`,
      });
      return;
    }
    setDeleting(true); // SOFORT setzen, nicht erst nach Validation
    const { error } = await supabase.rpc("admin_delete_user", { _user_id: p.id });
    setDeleting(false);
    if (error) {
      toast({ variant: "destructive", title: "Fehler", description: error.message });
      return;
    }
    const fullName = `${p.vorname} ${p.nachname}`.trim() || p.email || "Mitarbeiter";
    toast({ title: `${fullName} gelöscht`, description: "Alle zugehörigen Daten entfernt." });
    setDeletingProfile(null);
    setDeleteConfirmText("");
    load();
  };

  const setRole = async (userId: string, rolleId: string) => {
    const rolle = rollenListe.find((r) => r.id === rolleId);
    if (!rolle) return;
    // Selbst-Aussperrungs-Schutz: die EIGENE Rolle darf nur auf eine Rolle
    // mit Admin-Zugang geändert werden — sonst fliegt der Admin sofort aus
    // der Verwaltung und niemand kann es rückgängig machen.
    if (currentUser && userId === currentUser.id) {
      const { data: adminRecht } = await supabase
        .from("rollen_berechtigungen" as any)
        .select("berechtigung:berechtigungen!inner(schluessel)")
        .eq("rolle_id", rolleId)
        .in("berechtigung.schluessel", ["admin.view", "system.admin_panel"])
        .limit(1);
      if (!adminRecht || adminRecht.length === 0) {
        toast({
          variant: "destructive",
          title: "Nicht möglich",
          description:
            "Du kannst deine eigene Rolle nicht auf eine Rolle ohne Verwaltungs-Zugang ändern — du würdest dich selbst aussperren. Bitte einen anderen Admin darum.",
        });
        load(); // Dropdown zurücksetzen
        return;
      }
    }
    // Atomares UPDATE statt delete+insert: schlug der Insert fehl (z.B.
    // RLS beim Ändern der EIGENEN Rolle), hatte der User GAR KEINE Rolle
    // mehr — beim Admin selbst ein kompletter Lockout.
    // Der Sync-Trigger (fn_sync_user_role_enum) leitet aus rolle_id das
    // legacy role-ENUM ab — Custom-Rollen bekommen 'mitarbeiter' als Basis.
    const { data: updated, error } = await supabase
      .from("user_roles")
      .update({ rolle_id: rolleId })
      .eq("user_id", userId)
      .select("user_id");
    if (error) {
      toast({ variant: "destructive", title: "Fehler", description: error.message });
      return;
    }
    if (!updated || updated.length === 0) {
      // Kein user_roles-Eintrag vorhanden (Alt-Datenbestand) → anlegen.
      const { error: insErr } = await supabase
        .from("user_roles")
        .insert({ user_id: userId, role: rolle.legacy_enum ?? "mitarbeiter", rolle_id: rolleId });
      if (insErr) {
        toast({ variant: "destructive", title: "Fehler", description: insErr.message });
        return;
      }
    }
    toast({ title: `Rolle: ${rolle.bezeichnung}` });
    load();
  };

  /** Partie eines Mitarbeiters direkt in der Tabelle ändern. */
  const setPartie = async (userId: string, partieId: string | null) => {
    // Rückfrage gegen versehentliche Klicks im Schnell-Dropdown — ein
    // falscher Partie-Wechsel nimmt den MA unbemerkt aus der Polier-Übernahme.
    const p = profiles.find((x) => x.id === userId);
    const von = partien.find((x) => x.id === p?.partie_id)?.name ?? "keine Partie";
    const nach = partien.find((x) => x.id === partieId)?.name ?? "keine Partie";
    if (
      !window.confirm(
        `${p?.vorname ?? ""} ${p?.nachname ?? ""} von „${von}" nach „${nach}" verschieben?`,
      )
    ) {
      load(); // Dropdown auf echten Wert zurücksetzen
      return;
    }
    const { data: updated, error } = await supabase
      .from("profiles")
      .update({ partie_id: partieId })
      .eq("id", userId)
      .select("id");
    if (error || !updated || updated.length === 0) {
      toast({
        variant: "destructive",
        title: "Fehler",
        description: error?.message ?? "Keine Berechtigung.",
      });
      return;
    }
    toast({ title: `${p?.nachname ?? "Mitarbeiter"}: Partie → ${nach}` });
    load();
  };

  const saveProfile = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editing) return;
    const fd = new FormData(e.currentTarget);
    const str = (k: string) => ((fd.get(k) as string) || "").trim() || null;

    // 1) Nicht-sensitive Felder in profiles
    const profilePayload: any = {
      vorname: fd.get("vorname") as string,
      nachname: fd.get("nachname") as string,
      pers_nr: str("pers_nr"),
      telefon: str("telefon"),
      qualifikation: str("qualifikation"),
      fuehrerschein: str("fuehrerschein"),
      kran_berechtigung: fd.get("kran_berechtigung") === "on",
      in_tagesplanung: fd.get("in_tagesplanung") === "on",
      bsb_firma_als_baustelle: fd.get("bsb_firma_als_baustelle") === "on",
      zeiterfassung_typ:
        (fd.get("zeiterfassung_typ") as string) === "angestellter"
          ? "angestellter"
          : (fd.get("zeiterfassung_typ") as string) === "leasing"
            ? "leasing"
            : "bauarbeiter",
      leasing_firma:
        (fd.get("zeiterfassung_typ") as string) === "leasing" ? str("leasing_firma") : null,
      partie_id: (fd.get("partie_id") as string) || null,
      is_partieleiter: fd.get("is_partieleiter") === "on",
      ist_bauleiter: fd.get("ist_bauleiter") === "on",
      // Balkenfarbe NUR für Bauleiter speichern. Das Farbfeld ist immer mit
      // Grau vorbelegt — vorher bekam dadurch JEDER beim Speichern eine
      // Farbe verpasst, auch ohne Bauleiter-Häkchen. Genau daran hingen
      // Leute in der Poliereinsatz-Legende, die keine Bauleiter sind.
      planungsfarbe:
        fd.get("ist_bauleiter") === "on" ? str("planungsfarbe") : null,
      geburtsdatum: str("geburtsdatum"),
      geburtsort: str("geburtsort"),
      staatsangehoerigkeit: str("staatsangehoerigkeit"),
      wohn_strasse: str("wohn_strasse"),
      wohn_plz: str("wohn_plz"),
      wohn_ort: str("wohn_ort"),
      wohn_land: str("wohn_land"),
      erlernter_beruf: str("erlernter_beruf"),
      sonstige_pruefungen: str("sonstige_pruefungen"),
      bewerbung_als: str("bewerbung_als"),
    };
    // E-Mail: leeres Feld lässt den Bestand unangetastet (kein stilles
    // Löschen der Import-Platzhalter beim Speichern anderer Felder).
    const neueMail = str("email")?.toLowerCase() ?? null;
    const mailAuchLogin = fd.get("email_auch_login") === "on";
    if (neueMail && !mailAuchLogin) profilePayload.email = neueMail;

    // Telefon: Die Nummer wird IMMER im Profil gesichert. Als Anmeldenummer
    // setzt sie zusätzlich die Edge-Function (auth.users + profiles).
    // Vorher wurde die Nummer bei gesetztem Häkchen aus dem Profil-Update
    // gestrichen und nur von der Edge-Function geschrieben — schlug die
    // fehl (etwa wegen einer doppelten Nummer), war die eingetippte Nummer
    // weg. Genau das ist Johannes am 16.09. passiert.
    // Ein leeres Feld lässt die gespeicherte Nummer unangetastet, wie bei
    // der E-Mail — Löschen ist eine bewusste Handlung, kein Nebeneffekt.
    const neuesTelefon = str("telefon");
    const telefonE164 = neuesTelefon ? normalizeAtPhone(neuesTelefon) : null;
    const telefonAuchLogin = fd.get("telefon_auch_login") === "on";
    const istSchonAnmeldenummer =
      !!telefonE164 && !!anmeldung?.telefon && ziffern(anmeldung.telefon) === ziffern(telefonE164);
    if (telefonAuchLogin && !telefonE164) {
      toast({
        variant: "destructive",
        title: "Telefonnummer ungültig",
        description: "Für die Anmeldenummer bitte als 0664… oder +43… eingeben.",
      });
      return;
    }
    if (!neuesTelefon) delete profilePayload.telefon;
    else profilePayload.telefon = telefonE164 ?? neuesTelefon;

    const { error: pErr } = await supabase
      .from("profiles")
      .update(profilePayload)
      .eq("id", editing.id);
    if (pErr) {
      toast({ variant: "destructive", title: "Fehler", description: pErr.message });
      return;
    }

    // Anmelde-Adresse ändert die Edge-Function (Service-Role): auth.users
    // UND profiles gemeinsam — sonst kann sich der Mann mit der neuen
    // Adresse nicht anmelden.
    const istSchonAnmeldeAdresse =
      !!neueMail && !!anmeldung?.email && anmeldung.email.toLowerCase() === neueMail;
    if (neueMail && mailAuchLogin && !istSchonAnmeldeAdresse) {
      const { data: fnData, error: fnErr } = await supabase.functions.invoke(
        "admin-update-email",
        { body: { profile_id: editing.id, email: neueMail, auch_login: true } },
      );
      const fnFehler =
        fnErr?.message ?? (fnData && (fnData as any).error ? (fnData as any).error : null);
      if (fnFehler) {
        toast({
          variant: "destructive",
          title: "Anmelde-Adresse nicht geändert",
          description: `${fnFehler} — die E-Mail wurde deshalb nicht übernommen.`,
        });
      } else {
        toast({
          title: "Anmelde-Adresse geändert",
          description: `${editing.vorname} ${editing.nachname} meldet sich ab jetzt mit ${neueMail} an.`,
        });
      }
    }

    // Nur anstoßen, wenn sich dadurch etwas ändert — ist die Nummer schon
    // die Anmeldenummer, gibt es nichts zu tun.
    if (telefonE164 && telefonAuchLogin && !istSchonAnmeldenummer) {
      const { data: fnData, error: fnErr } = await supabase.functions.invoke(
        "admin-update-email",
        { body: { profile_id: editing.id, telefon: telefonE164, telefon_auch_login: true } },
      );
      const fnFehler =
        fnErr?.message ?? (fnData && (fnData as any).error ? (fnData as any).error : null);
      if (fnFehler) {
        toast({
          variant: "destructive",
          title: "Anmeldenummer nicht geändert",
          description: `${fnFehler} — die Telefonnummer wurde deshalb nicht übernommen.`,
        });
      } else {
        toast({
          title: "Anmeldenummer geändert",
          description: `${editing.vorname} ${editing.nachname} kann sich ab jetzt mit ${(fnData as any)?.telefon ?? neuesTelefon} anmelden.`,
        });
      }
    }

    // 2) Sensitive Felder in profiles_sensitive (RLS: nur Admin)
    const stundenlohnStr = str("stundenlohn");
    const sensitivePayload: any = {
      profile_id: editing.id,
      sv_nr: str("sv_nr"),
      religion: str("religion"),
      familienstand: str("familienstand"),
      bank_name: str("bank_name"),
      bank_bic: str("bank_bic"),
      bank_iban: str("bank_iban"),
      stundenlohn: stundenlohnStr ? Math.max(0, Number(stundenlohnStr)) : null,
      zulagen: str("zulagen"),
      letzter_arbeitgeber: str("letzter_arbeitgeber"),
      vorbeschaeftigung_von: str("vorbeschaeftigung_von"),
      vorbeschaeftigung_bis: str("vorbeschaeftigung_bis"),
      personal_vermerke: str("personal_vermerke"),
      vorstellungsdatum: str("vorstellungsdatum"),
    };
    const { error: sErr } = await supabase
      .from("profiles_sensitive")
      .upsert(sensitivePayload, { onConflict: "profile_id" });
    if (sErr) {
      // Wenn RLS blockt (Nicht-Admin) → ignorieren, profile-Update ist trotzdem durch
      console.warn("profiles_sensitive update failed", sErr.message);
    }

    // Das Soll-Modell muss dem Schalter folgen: Angestellte rechnen mit
    // 8,5 Mo–Do / 5 Fr, Bauarbeiter mit dem Arbeitszeitkalender. Bliebe das
    // Modell stehen, wäre das DELTA im Tätigkeitsbericht dauerhaft falsch.
    //
    // Nur anfassen, wenn es sich wirklich ändert — ein bewusst gesetztes
    // Sondermodell (fix_40h, individuell) darf nicht überschrieben werden,
    // bloß weil jemand das Personalblatt gespeichert hat.
    const istAngestellter = profilePayload.zeiterfassung_typ === "angestellter";
    const { data: kSet } = await supabase
      .from("profile_konten_settings")
      .select("arbeitszeitmodell")
      .eq("profile_id", editing.id)
      .maybeSingle();
    const modellJetzt = (kSet as any)?.arbeitszeitmodell ?? null;
    const modellSoll = istAngestellter
      ? "angestellter"
      : modellJetzt === "angestellter"
      ? "zimmerei_sommer" // zurück auf den Arbeiter-Kalender
      : modellJetzt; // Sondermodell unangetastet lassen
    if (modellSoll !== modellJetzt || modellJetzt === null) {
      const { error: kErr } = await supabase
        .from("profile_konten_settings")
        .upsert(
          {
            profile_id: editing.id,
            arbeitszeitmodell: modellSoll ?? "zimmerei_sommer",
          } as any,
          { onConflict: "profile_id" },
        );
      if (kErr) {
        toast({
          variant: "destructive",
          title: "Zeiterfassungs-Art gespeichert, Soll-Modell nicht",
          description: kErr.message,
        });
      }
    }

    toast({ title: "Mitarbeiter aktualisiert" });
    closeEdit();
    load();
  };

  const savePartie = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editingPartie) return;
    const fd = new FormData(e.currentTarget);
    const payload = {
      name: fd.get("name") as string,
      farbcode: fd.get("farbcode") as string,
      partieleiter_id: (fd.get("partieleiter_id") as string) || null,
      beschreibung: (fd.get("beschreibung") as string) || null,
    };
    const { error } = editingPartie.id
      ? await supabase.from("partien").update(payload).eq("id", editingPartie.id)
      : await supabase.from("partien").insert(payload as any);
    if (error) {
      toast({ variant: "destructive", title: "Fehler", description: error.message });
      return;
    }
    toast({ title: editingPartie.id ? "Partie aktualisiert" : "Partie angelegt" });
    setEditingPartie(null);
    load();
  };

  const deletePartie = async (id: string) => {
    if (!confirm("Partie wirklich löschen? Mitarbeiter werden entkoppelt.")) return;
    const { error } = await supabase.from("partien").delete().eq("id", id);
    if (error) {
      toast({ variant: "destructive", title: "Fehler", description: error.message });
    } else {
      toast({ title: "Partie gelöscht" });
      load();
    }
  };

  const assignMember = async (profileId: string, partieId: string | null) => {
    const { error } = await supabase
      .from("profiles")
      .update({ partie_id: partieId })
      .eq("id", profileId);
    if (error) {
      toast({ variant: "destructive", title: "Fehler", description: error.message });
    } else {
      load();
    }
  };

  const setPartieleiter = async (partieId: string, profileId: string | null) => {
    const { error } = await supabase
      .from("partien")
      .update({ partieleiter_id: profileId })
      .eq("id", partieId);
    if (error) {
      toast({ variant: "destructive", title: "Fehler", description: error.message });
    } else {
      // mark/unmark profile as partieleiter
      if (profileId) {
        await supabase.from("profiles").update({ is_partieleiter: true }).eq("id", profileId);
      }
      toast({ title: "Partieleiter aktualisiert" });
      load();
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Mitarbeiter & Partien"
        description="Verwalten Sie Mitarbeiter, Rollen und Partien (Teams)."
      />

      <Tabs value={tab} onValueChange={onTabChange}>
        <TabsList>
          <TabsTrigger value="mitarbeiter">Mitarbeiter ({stammProfiles.length})</TabsTrigger>
          <TabsTrigger value="leasing">Leasing Personal ({leasingProfiles.length})</TabsTrigger>
          <TabsTrigger value="partien">Partien ({partien.length})</TabsTrigger>
          <TabsTrigger value="ordner">Ordner-Sichtbarkeit</TabsTrigger>
        </TabsList>

        <TabsContent value="mitarbeiter">
          <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <Button
                variant={!zeigeArchiv ? "default" : "outline"}
                size="sm"
                onClick={() => {
                  setZeigeArchiv(false);
                  setNurNeue(false);
                }}
              >
                Aktive ({stammProfiles.filter((p) => p.is_active).length})
              </Button>
              <Button
                variant={zeigeArchiv ? "default" : "outline"}
                size="sm"
                onClick={() => {
                  setZeigeArchiv(true);
                  setNurNeue(false);
                }}
              >
                Archiv ({stammProfiles.filter((p) => !p.is_active).length})
              </Button>
              {stammProfiles.filter((p) => !p.is_active && p.je_freigeschaltet === false).length > 0 && (
                <span
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    setZeigeArchiv(true);
                    setNurNeue((v) => !v);
                  }}
                  className={`text-xs cursor-pointer rounded-full px-2 py-0.5 ${
                    nurNeue ? "bg-amber-100 text-amber-900 font-medium" : "text-muted-foreground hover:underline"
                  }`}
                  title={nurNeue ? "Wieder alle zeigen" : "Nur die neuen Anmeldungen zeigen"}
                >
                  · {stammProfiles.filter((p) => !p.is_active && p.je_freigeschaltet === false).length} neue
                  Anmeldung wartet
                </span>
              )}
            </div>
            <Button onClick={() => setNewOpen(true)} size="sm">
              <UserPlus className="h-4 w-4 mr-1.5" />
              Neuer Mitarbeiter
            </Button>
          </div>

          {/* Mobile: cards */}
          <div className="md:hidden space-y-2">
            {listeProfiles.map((p) => {
              const partie = partien.find((x) => x.id === p.partie_id);
              return (
                <Card key={p.id}>
                  <CardContent className="p-3 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-sm">
                          {p.nachname} {p.vorname}
                        </div>
                        {doppelVon(p) && (
                          <div className="text-[11px] text-amber-800">
                            Gibt es schon als {doppelVon(p)!.vorname} {doppelVon(p)!.nachname} — nicht freischalten, sonst doppelt.
                            {darfMaBearbeiten && (
                              <button
                                type="button"
                                onClick={() => zusammenfuehren(p)}
                                className="ml-1.5 underline font-medium hover:text-red-700"
                              >
                                Zusammenführen
                              </button>
                            )}
                          </div>
                        )}
                        <div className="text-xs text-muted-foreground truncate">{p.email}</div>
                        <div className="text-[10px] text-muted-foreground">
                          {p.pers_nr ? `Pers.-Nr. ${p.pers_nr}` : ""}
                          {p.is_partieleiter ? (p.pers_nr ? " · " : "") + "Partieleiter" : ""}
                          {p.kran_berechtigung ? " · Kran" : ""}
                        </div>
                      </div>
                      {p.is_active ? (
                        <Badge className="bg-emerald-600 shrink-0">
                          <CheckCircle2 className="h-3 w-3 mr-1" /> aktiv
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="shrink-0">
                          <XCircle className="h-3 w-3 mr-1" />
                          {p.je_freigeschaltet ? "archiviert" : "wartet auf Freischaltung"}
                        </Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2 items-center text-xs">
                      {partie && (
                        <Badge
                          variant="outline"
                          style={{ borderColor: partie.farbcode, color: partie.farbcode }}
                        >
                          {partie.name}
                        </Badge>
                      )}
                      <select
                        value={roles[p.id] ?? mitarbeiterRolleId}
                        onChange={(e) => setRole(p.id, e.target.value)}
                        className="h-9 text-xs rounded-md border bg-background px-2 flex-1 min-w-0"
                      >
                        {rollenListe.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.bezeichnung}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex gap-2 pt-1">
                      {darfMaBearbeiten && (
                        <Button
                          variant={p.is_active ? "outline" : "default"}
                          size="sm"
                          className="flex-1 h-10"
                          onClick={() => freischaltenOderFragen(p)}
                        >
                          {p.is_active
                            ? "Archivieren"
                            : p.je_freigeschaltet
                              ? "Wiederherstellen"
                              : "Freischalten"}
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-10"
                        onClick={() => openEdit(p)}
                        aria-label="Bearbeiten"
                      >
                        <Edit className="h-4 w-4" />
                      </Button>
                      {canManageRights && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-10"
                          onClick={() => setRechteFuer(p)}
                          aria-label="Rechte"
                          title="Rechte und Ordner — Ausnahmen zur Rolle"
                        >
                          <ShieldCheck className="h-4 w-4" />
                        </Button>
                      )}
                      {canDeleteMa && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-10 text-destructive hover:bg-destructive/10 hover:text-destructive"
                          onClick={() => openDelete(p)}
                          aria-label="Endgültig löschen"
                          title="Endgültig löschen (mit allen Buchungen)"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
            {listeProfiles.length === 0 && (
              <Card>
                <CardContent className="p-6 text-center text-sm text-muted-foreground">
                  {zeigeArchiv ? "Archiv ist leer." : "Noch keine Mitarbeiter."}
                </CardContent>
              </Card>
            )}
          </div>

          {/* Desktop: table */}
          <Card className="hidden md:block">
            <CardContent className="p-0 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Pers.-Nr.</TableHead>
                    <TableHead>E-Mail</TableHead>
                    <TableHead>Partie</TableHead>
                    <TableHead>Rolle</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Aktion</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {listeProfiles.map((p) => {
                    const partie = partien.find((x) => x.id === p.partie_id);
                    return (
                      <TableRow key={p.id}>
                        <TableCell>
                          <div className="font-medium">
                            {p.nachname} {p.vorname}
                          </div>
                          {doppelVon(p) && (
                            <div className="text-[11px] text-amber-800">
                              Gibt es schon als {doppelVon(p)!.vorname} {doppelVon(p)!.nachname} — nicht freischalten, sonst doppelt.
                              {darfMaBearbeiten && (
                                <button
                                  type="button"
                                  onClick={() => zusammenfuehren(p)}
                                  className="ml-1.5 underline font-medium hover:text-red-700"
                                >
                                  Zusammenführen
                                </button>
                              )}
                            </div>
                          )}
                          <div className="text-xs text-muted-foreground">
                            {p.is_partieleiter ? "Partieleiter" : ""}
                            {p.kran_berechtigung ? (p.is_partieleiter ? " · " : "") + "Kran" : ""}
                          </div>
                        </TableCell>
                        <TableCell>{p.pers_nr ?? "—"}</TableCell>
                        <TableCell className="text-xs">{p.email}</TableCell>
                        <TableCell>
                          <select
                            value={p.partie_id ?? ""}
                            onChange={(e) => setPartie(p.id, e.target.value || null)}
                            className="h-8 text-xs rounded-md border bg-background px-2 max-w-[160px]"
                            style={
                              partie
                                ? { borderColor: partie.farbcode, color: partie.farbcode }
                                : undefined
                            }
                          >
                            <option value="">— keine —</option>
                            {partien.map((pp) => (
                              <option key={pp.id} value={pp.id}>
                                {pp.name}
                              </option>
                            ))}
                          </select>
                        </TableCell>
                        <TableCell>
                          <select
                            value={roles[p.id] ?? mitarbeiterRolleId}
                            onChange={(e) => setRole(p.id, e.target.value)}
                            className="h-8 text-xs rounded-md border bg-background px-2"
                          >
                            {rollenListe.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.bezeichnung}
                              </option>
                            ))}
                          </select>
                        </TableCell>
                        <TableCell>
                          {p.is_active ? (
                            <Badge variant="default" className="bg-emerald-600">
                              <CheckCircle2 className="h-3 w-3 mr-1" /> aktiv
                            </Badge>
                          ) : (
                            <Badge variant="outline">
                              <XCircle className="h-3 w-3 mr-1" /> inaktiv
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-right space-x-1">
                          {darfMaBearbeiten && (
                            <Button
                              variant={p.is_active ? "outline" : "default"}
                              size="sm"
                              onClick={() => freischaltenOderFragen(p)}
                            >
                              {p.is_active
                            ? "Archivieren"
                            : p.je_freigeschaltet
                              ? "Wiederherstellen"
                              : "Freischalten"}
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => openEdit(p)}
                            aria-label="Bearbeiten"
                          >
                            <Edit className="h-4 w-4" />
                          </Button>
                          {canManageRights && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setRechteFuer(p)}
                              aria-label="Rechte"
                              title="Rechte und Ordner — Ausnahmen zur Rolle"
                            >
                              <ShieldCheck className="h-4 w-4" />
                            </Button>
                          )}
                          {canDeleteMa && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                              onClick={() => openDelete(p)}
                              aria-label="Endgültig löschen"
                              title="Endgültig löschen (inkl. aller Buchungen)"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {profiles.length === 0 && (
                <div className="p-8 text-center text-sm text-muted-foreground">
                  Noch keine Mitarbeiter. Mitarbeiter müssen sich registrieren und werden hier
                  angezeigt.
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="leasing">
          <LeasingPersonalTab
            personen={leasingProfiles}
            partien={partien}
            darfBearbeiten={darfMaBearbeiten}
            onPartie={(id, partieId) => setPartie(id, partieId)}
            onBearbeiten={(p) => openEdit(p)}
            onAktivUmschalten={(p) => toggleActive(p)}
            onNeu={() => load()}
          />
        </TabsContent>

        <TabsContent value="partien">
          <div className="flex justify-end gap-2 mb-3">
            <Button variant="outline" asChild>
              <Link to="/arbeitsplanung?ansicht=polier">
                <CalendarDays className="h-4 w-4 mr-2" /> Zum Poliereinsatz
              </Link>
            </Button>
            <Button onClick={() => setEditingPartie({ farbcode: "#3b82f6" })}>
              <Plus className="h-4 w-4 mr-2" /> Neue Partie
            </Button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {partien.map((p) => {
              const leiter = profiles.find((x) => x.id === p.partieleiter_id);
              const members = profiles.filter((x) => x.partie_id === p.id);
              return (
                <Card key={p.id}>
                  <CardContent className="p-4 space-y-3">
                    {/* Header */}
                    <div className="flex items-center gap-3">
                      <div
                        className="h-10 w-10 rounded-md shrink-0"
                        style={{ background: p.farbcode }}
                      />
                      <div className="flex-1 min-w-0">
                        <div className="font-semibold text-base truncate">{p.name}</div>
                        <div className="text-xs text-muted-foreground truncate">
                          {p.beschreibung || `${members.length} Mitglieder`}
                        </div>
                      </div>
                      <Button variant="ghost" size="icon" onClick={() => setEditingPartie(p)} aria-label="Bearbeiten">
                        <Edit className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost" size="icon" onClick={() => deletePartie(p.id)} aria-label="Löschen">
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>

                    {/* Partieleiter */}
                    <div className="border-t pt-2">
                      <Label className="text-[10px] uppercase tracking-wide">Partieleiter</Label>
                      <select
                        value={p.partieleiter_id ?? ""}
                        onChange={(e) => setPartieleiter(p.id, e.target.value || null)}
                        className="w-full h-9 rounded-md border bg-background px-2 text-sm mt-1"
                      >
                        <option value="">— keiner —</option>
                        {members.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.vorname} {m.nachname}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Mitglieder-Liste */}
                    <div className="border-t pt-2">
                      <div className="flex items-center justify-between mb-2">
                        <Label className="text-[10px] uppercase tracking-wide">
                          Mitglieder ({members.length})
                        </Label>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          onClick={() => setAssignToPartie(p)}
                        >
                          <Plus className="h-3 w-3 mr-1" /> Hinzufügen
                        </Button>
                      </div>
                      {members.length === 0 ? (
                        <div className="text-xs text-muted-foreground italic">
                          Keine Mitarbeiter zugeordnet
                        </div>
                      ) : (
                        <div className="space-y-1">
                          {members.map((m) => (
                            <div
                              key={m.id}
                              className="flex items-center gap-2 px-2 py-1.5 rounded bg-muted/40 text-sm"
                            >
                              <div
                                className="h-6 w-6 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0"
                                style={{ background: p.farbcode, color: "white" }}
                              >
                                {m.vorname[0]}
                                {m.nachname[0]}
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="truncate text-xs">
                                  {m.vorname} {m.nachname}
                                  {m.id === p.partieleiter_id && (
                                    <Badge variant="outline" className="ml-1 text-[9px] px-1 py-0">
                                      Leiter
                                    </Badge>
                                  )}
                                </div>
                              </div>
                              <button
                                onClick={() => assignMember(m.id, null)}
                                className="text-muted-foreground hover:text-destructive p-1"
                                aria-label="Aus Partie entfernen"
                              >
                                <XCircle className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          {/* Assign-Members Dialog */}
          <Dialog open={!!assignToPartie} onOpenChange={(o) => !o && setAssignToPartie(null)}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Mitarbeiter zu „{assignToPartie?.name}" hinzufügen</DialogTitle>
              </DialogHeader>
              <div className="space-y-1 max-h-96 overflow-y-auto">
                {profiles
                  .filter((p) => !p.partie_id || p.partie_id === assignToPartie?.id)
                  .map((m) => {
                    const inThis = m.partie_id === assignToPartie?.id;
                    return (
                      <label
                        key={m.id}
                        className="flex items-center gap-3 p-2.5 rounded hover:bg-muted/60 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={inThis}
                          onChange={(e) => {
                            if (e.target.checked) assignMember(m.id, assignToPartie!.id);
                            else assignMember(m.id, null);
                          }}
                          className="h-5 w-5"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="font-medium text-sm">
                            {m.vorname} {m.nachname}
                          </div>
                          <div className="text-xs text-muted-foreground truncate">
                            {m.qualifikation ?? m.email}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                {profiles.filter((p) => !p.partie_id).length === 0 &&
                  profiles.filter((p) => p.partie_id === assignToPartie?.id).length === 0 && (
                    <div className="text-center text-sm text-muted-foreground p-6">
                      Alle Mitarbeiter sind bereits anderen Partien zugeordnet.
                    </div>
                  )}
              </div>
              <DialogFooter>
                <Button onClick={() => setAssignToPartie(null)}>Fertig</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </TabsContent>

        <TabsContent value="ordner">
          <OrdnerVisibilitySettings />
        </TabsContent>
      </Tabs>

      {/* Neuer Mitarbeiter — Anlage durch Admin */}
      <MitarbeiterRechteDialog
        open={!!rechteFuer}
        onClose={() => {
          setRechteFuer(null);
          load();
        }}
        profil={rechteFuer as any}
        rolleId={rechteFuer ? roles[rechteFuer.id] ?? null : null}
        rolleSchluessel={rechteFuer ? rollenListe.find((r) => r.id === roles[rechteFuer.id])?.schluessel ?? null : null}
      />
      <NewMitarbeiterDialog
        open={newOpen}
        onClose={() => setNewOpen(false)}
        partien={partien}
        onCreated={(result) => {
          setCredentials(result);
          load();
        }}
      />

      {/* Post-Anlage: Credentials anzeigen */}
      <CredentialsResultDialog
        result={credentials}
        onClose={() => setCredentials(null)}
      />

      {/* Edit profile dialog — Personalanlageblatt 1:1 */}
      <Dialog open={!!editing} onOpenChange={(open) => { if (!open) closeEdit(); }}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Personalanlageblatt — {editing?.vorname} {editing?.nachname}</DialogTitle>
          </DialogHeader>
          {editing && (
            <form onSubmit={saveProfile} className="space-y-5">
              {/* Stammdaten */}
              <section className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">
                  Stammdaten
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>Vorname *</Label>
                    <Input name="vorname" defaultValue={editing.vorname} required />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Nachname *</Label>
                    <Input name="nachname" defaultValue={editing.nachname} required />
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label>E-Mail</Label>
                    <Input
                      name="email"
                      type="email"
                      // Die Import-Platzhalter (…@willroider.invalid) sind
                      // keine echten Adressen — Feld leer anbieten.
                      defaultValue={
                        editing.email && !editing.email.endsWith("@willroider.invalid")
                          ? editing.email
                          : ""
                      }
                      placeholder="name@firma.at"
                    />
                    <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        name="email_auch_login"
                        className="h-3.5 w-3.5"
                        checked={emailLoginHaken}
                        onChange={(e) => setEmailLoginHaken(e.target.checked)}
                      />
                      Auch als Anmelde-Adresse übernehmen — der Mitarbeiter meldet sich
                      künftig mit dieser E-Mail an
                    </label>
                  </div>
                  <div className="space-y-1.5">
                    <Label>Geburtsdatum</Label>
                    <Input
                      name="geburtsdatum"
                      type="date"
                      defaultValue={editing.geburtsdatum ?? ""}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Geburtsort</Label>
                    <Input name="geburtsort" defaultValue={editing.geburtsort ?? ""} />
                  </div>
                  <div className="space-y-1.5">
                    <Label>SV-Nummer</Label>
                    <Input
                      name="sv_nr"
                      defaultValue={editingSensitive?.sv_nr ?? ""}
                      placeholder="10-stellig"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Staatsangehörigkeit</Label>
                    <Input
                      name="staatsangehoerigkeit"
                      defaultValue={editing.staatsangehoerigkeit ?? ""}
                      placeholder="z.B. AT"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Religiöses Bekenntnis</Label>
                    <Input name="religion" defaultValue={editingSensitive?.religion ?? ""} />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Familienstand</Label>
                    <select
                      name="familienstand"
                      defaultValue={editingSensitive?.familienstand ?? ""}
                      className="w-full h-10 rounded-md border bg-background px-3 text-sm"
                    >
                      <option value="">—</option>
                      <option value="ledig">ledig</option>
                      <option value="verheiratet">verheiratet</option>
                      <option value="geschieden">geschieden</option>
                      <option value="verwitwet">verwitwet</option>
                      <option value="Lebensgemeinschaft">Lebensgemeinschaft</option>
                    </select>
                  </div>
                </div>
              </section>

              {/* Wohnort */}
              <section className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">
                  Wohnort
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="sm:col-span-2 space-y-1.5">
                    <Label>Straße + Hausnummer</Label>
                    <Input name="wohn_strasse" defaultValue={editing.wohn_strasse ?? ""} />
                  </div>
                  <div className="space-y-1.5">
                    <Label>PLZ</Label>
                    <Input name="wohn_plz" defaultValue={editing.wohn_plz ?? ""} />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Ort</Label>
                    <Input name="wohn_ort" defaultValue={editing.wohn_ort ?? ""} />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Land</Label>
                    <Input
                      name="wohn_land"
                      defaultValue={editing.wohn_land ?? ""}
                      placeholder="z.B. Österreich"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Telefon</Label>
                    <Input
                      name="telefon"
                      type="tel"
                      // Steht im Profil nichts, aber am Login schon: die
                      // Anmeldenummer anzeigen, damit sie nicht „verschwunden" wirkt.
                      defaultValue={
                        editing.telefon ?? (anmeldung?.telefon ? `+${ziffern(anmeldung.telefon)}` : "")
                      }
                      placeholder="0664 1234567"
                    />
                    <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        name="telefon_auch_login"
                        className="h-3.5 w-3.5"
                        checked={telefonLoginHaken}
                        onChange={(e) => setTelefonLoginHaken(e.target.checked)}
                      />
                      Auch als Anmeldenummer übernehmen — der Mitarbeiter kann sich
                      künftig mit dieser Nummer anmelden
                    </label>
                    <div className="text-[11px] text-muted-foreground">
                      {anmeldung === null
                        ? "Anmeldung wird geprüft …"
                        : anmeldung.telefon
                          ? `Anmeldenummer derzeit: +${ziffern(anmeldung.telefon)}`
                          : anmeldung.email && !anmeldung.email.endsWith("@willroider.invalid")
                            ? `Anmeldung derzeit per E-Mail (${anmeldung.email}), keine Anmeldenummer`
                            : "Noch keine Anmeldenummer hinterlegt"}
                    </div>
                  </div>
                </div>
              </section>

              {/* Beruflich */}
              <section className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">
                  Beruflich
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>Erlernter Beruf</Label>
                    <Input
                      name="erlernter_beruf"
                      defaultValue={editing.erlernter_beruf ?? ""}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Bewerbung als</Label>
                    <Input
                      name="bewerbung_als"
                      defaultValue={editing.bewerbung_als ?? ""}
                      placeholder="z.B. Zimmerer"
                    />
                  </div>
                  <div className="sm:col-span-2 space-y-1.5">
                    <Label>Letzter Arbeitgeber</Label>
                    <Input
                      name="letzter_arbeitgeber"
                      defaultValue={editingSensitive?.letzter_arbeitgeber ?? ""}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Beschäftigt von</Label>
                    <Input
                      name="vorbeschaeftigung_von"
                      type="date"
                      defaultValue={editingSensitive?.vorbeschaeftigung_von ?? ""}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Beschäftigt bis</Label>
                    <Input
                      name="vorbeschaeftigung_bis"
                      type="date"
                      defaultValue={editingSensitive?.vorbeschaeftigung_bis ?? ""}
                    />
                  </div>
                </div>
              </section>

              {/* Qualifikationen */}
              <section className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">
                  Qualifikationen & Prüfungen
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>Qualifikation (intern)</Label>
                    <Input
                      name="qualifikation"
                      defaultValue={editing.qualifikation ?? ""}
                      placeholder="z.B. Polier, Lehrling 2.LJ"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Führerscheinklasse</Label>
                    <Input
                      name="fuehrerschein"
                      defaultValue={editing.fuehrerschein ?? ""}
                      placeholder="B, C, CE..."
                    />
                  </div>
                  <div className="sm:col-span-2 space-y-1.5">
                    <Label>Sonstige Prüfungen / Geräteschein etc.</Label>
                    <Textarea
                      name="sonstige_pruefungen"
                      defaultValue={editing.sonstige_pruefungen ?? ""}
                      rows={2}
                      placeholder="z.B. Staplerschein, Kettensägenschein, ..."
                    />
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <Switch
                      id="kran_berechtigung"
                      name="kran_berechtigung"
                      defaultChecked={!!editing.kran_berechtigung}
                    />
                    <Label htmlFor="kran_berechtigung">Kran-Berechtigung</Label>
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <Switch
                      id="in_tagesplanung"
                      name="in_tagesplanung"
                      defaultChecked={(editing as any).in_tagesplanung !== false}
                    />
                    <Label htmlFor="in_tagesplanung">
                      In Tagesplanung einteilbar
                      <span className="block text-[11px] font-normal text-muted-foreground">
                        Aus = erscheint nicht in der Auswahl/Übernahme (Büro, Bauleitung …)
                      </span>
                    </Label>
                  </div>
                  {/* Ausnahmeregelung (J. Maurer 02.12.2026): „ist immer Baustelle auf dem Bericht einzutragen“ */}
                  <div className="flex items-center gap-2 pt-1">
                    <Switch
                      id="bsb_firma_als_baustelle"
                      name="bsb_firma_als_baustelle"
                      defaultChecked={!!(editing as any).bsb_firma_als_baustelle}
                    />
                    <Label htmlFor="bsb_firma_als_baustelle">
                      Am Stundenbericht immer Baustelle
                      <span className="block text-[11px] font-normal text-muted-foreground">
                        Ausnahmeregelung: Firma-Stunden auf einer Baustelle stehen am Bericht als Baustelle (ohne „in der Firma“)
                      </span>
                    </Label>
                  </div>

                  {/* Wo schreibt diese Person ihre Stunden? Steuert den
                      Menüpunkt und die Soll-Stunden (Angestellte: 8,5 Mo–Do,
                      5 Fr = 39 h statt Arbeitszeitkalender). */}
                  <div className="sm:col-span-2 pt-1">
                    <Label className="text-xs">Zeiterfassung</Label>
                    <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
                      {[
                        {
                          wert: "bauarbeiter",
                          titel: "Bauarbeiter",
                          text: "Tageserfassung mit Baustelle, Zulagen, Taggeld und Fahrtgeld",
                        },
                        {
                          wert: "angestellter",
                          titel: "Angestellter",
                          text: "Tätigkeitsbericht — Kostenstelle × Tag, Periode 21.–20.",
                        },
                        {
                          wert: "leasing",
                          titel: "Leasing Personal",
                          text: "Kein Zugang zur App — der Polier schreibt die Stunden, kein Stundenbericht",
                        },
                      ].map((o) => (
                        <label
                          key={o.wert}
                          className="flex items-start gap-2 rounded-md border p-2 cursor-pointer hover:bg-muted/50 has-[:checked]:border-primary has-[:checked]:bg-primary/5"
                        >
                          <input
                            type="radio"
                            name="zeiterfassung_typ"
                            value={o.wert}
                            defaultChecked={
                              ((editing as any).zeiterfassung_typ ?? "bauarbeiter") === o.wert
                            }
                            className="mt-1"
                          />
                          <span className="text-sm leading-tight">
                            {o.titel}
                            <span className="block text-[11px] font-normal text-muted-foreground">
                              {o.text}
                            </span>
                          </span>
                        </label>
                      ))}
                    </div>
                    {/* Verleihfirma — nur für Leasing Personal gespeichert */}
                    <div className="mt-2 space-y-1">
                      <Label className="text-xs">Leasing-Firma (nur bei Leasing Personal, optional)</Label>
                      <Input
                        name="leasing_firma"
                        defaultValue={(editing as any).leasing_firma ?? ""}
                        placeholder="z. B. Trenkwalder"
                        className="h-9"
                      />
                    </div>
                  </div>
                </div>
              </section>

              {/* Bank */}
              <section className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">
                  Bankverbindung
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>Bank</Label>
                    <Input name="bank_name" defaultValue={editingSensitive?.bank_name ?? ""} />
                  </div>
                  <div className="space-y-1.5">
                    <Label>BIC</Label>
                    <Input
                      name="bank_bic"
                      defaultValue={editingSensitive?.bank_bic ?? ""}
                      placeholder="z.B. RZSTAT2GXXX"
                    />
                  </div>
                  <div className="sm:col-span-2 space-y-1.5">
                    <Label>IBAN</Label>
                    <Input
                      name="bank_iban"
                      defaultValue={editingSensitive?.bank_iban ?? ""}
                      placeholder="AT00 0000 0000 0000 0000"
                      pattern="^[A-Za-z]{2}[0-9]{2}[A-Za-z0-9 ]{1,30}$"
                      title="IBAN-Format: 2 Buchstaben + 2 Ziffern + bis 30 alphanumerische Zeichen (Leerzeichen erlaubt)"
                    />
                  </div>
                </div>
              </section>

              {/* Lohn & Vermerke */}
              <section className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">
                  Lohn & Vermerke
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>Datum der Vorstellung</Label>
                    <Input
                      name="vorstellungsdatum"
                      type="date"
                      defaultValue={editingSensitive?.vorstellungsdatum ?? ""}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Pers.-Nr. (intern)</Label>
                    <Input name="pers_nr" defaultValue={editing.pers_nr ?? ""} />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Stundenlohn (EUR)</Label>
                    <Input
                      name="stundenlohn"
                      type="number"
                      step="0.01"
                      min="0"
                      inputMode="decimal"
                      defaultValue={editingSensitive?.stundenlohn ?? ""}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Zulagen</Label>
                    <Input
                      name="zulagen"
                      defaultValue={editingSensitive?.zulagen ?? ""}
                      placeholder="z.B. KFZ-Zulage 80,–"
                    />
                  </div>
                  <div className="sm:col-span-2 space-y-1.5">
                    <Label>Sonstige Vermerke</Label>
                    <Textarea
                      name="personal_vermerke"
                      defaultValue={editingSensitive?.personal_vermerke ?? ""}
                      rows={3}
                    />
                  </div>
                </div>
              </section>

              {/* Partie */}
              <section className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">
                  Partie-Zuordnung
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>Partie</Label>
                    <select
                      name="partie_id"
                      defaultValue={editing.partie_id ?? ""}
                      className="w-full h-10 rounded-md border bg-background px-3 text-sm"
                    >
                      <option value="">— ohne Partie —</option>
                      {partien.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex items-center gap-2 pt-7">
                    <Switch
                      id="is_partieleiter"
                      name="is_partieleiter"
                      defaultChecked={!!editing.is_partieleiter}
                    />
                    <Label htmlFor="is_partieleiter">Partieleiter / Polier</Label>
                  </div>
                  <div className="flex items-center gap-2 pt-7">
                    <Switch
                      id="ist_bauleiter"
                      name="ist_bauleiter"
                      checked={istBauleiter}
                      onCheckedChange={setIstBauleiter}
                    />
                    <Label htmlFor="ist_bauleiter">Bauleiter (im Baustellen-Formular wählbar)</Label>
                  </div>
                  {/* Farbe nur zeigen, wenn der Schalter an ist — sonst
                      suggeriert ein gefülltes Farbfeld eine Bauleiter-
                      Eigenschaft, die gar nicht gesetzt ist. */}
                  {istBauleiter ? (
                    <div>
                      <Label
                        htmlFor="planungsfarbe"
                        className="text-[10px] uppercase tracking-wide"
                      >
                        Balkenfarbe (Poliereinsatz)
                      </Label>
                      <div className="flex items-center gap-2 mt-1">
                        <input
                          id="planungsfarbe"
                          name="planungsfarbe"
                          type="color"
                          defaultValue={editing.planungsfarbe ?? "#6b7280"}
                          className="h-9 w-14 rounded-md border bg-background p-0.5 cursor-pointer"
                        />
                        <span className="text-[10px] text-muted-foreground">
                          Farbe der Balken in der Poliereinsatz-Ansicht.
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="text-[10px] text-muted-foreground pt-7">
                      Balkenfarbe gibt es nur für Bauleiter — beim Speichern
                      wird eine vorhandene Farbe entfernt.
                    </div>
                  )}
                </div>
              </section>

              {/* Erlaubte Zulagen */}
              <MaZulagenSection mitarbeiterId={editing.id} />

              <DialogFooter className="sticky bottom-0 bg-card pt-3 border-t">
                <Button type="button" variant="outline" onClick={closeEdit}>
                  Abbrechen
                </Button>
                <Button type="submit">Speichern</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Partie dialog */}
      <Dialog open={!!editingPartie} onOpenChange={(open) => !open && setEditingPartie(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingPartie?.id ? "Partie bearbeiten" : "Neue Partie"}</DialogTitle>
          </DialogHeader>
          {editingPartie && (
            <form onSubmit={savePartie} className="space-y-3">
              <div className="space-y-1.5">
                <Label>Name *</Label>
                <Input name="name" defaultValue={editingPartie.name ?? ""} required />
              </div>
              <div className="space-y-1.5">
                <Label>Farbcode</Label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    name="farbcode"
                    defaultValue={editingPartie.farbcode ?? "#3b82f6"}
                    className="h-10 w-16 rounded border"
                  />
                  <span className="text-xs text-muted-foreground">
                    Wird im Gantt-Chart verwendet.
                  </span>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>Partieleiter</Label>
                <select
                  name="partieleiter_id"
                  defaultValue={editingPartie.partieleiter_id ?? ""}
                  className="w-full h-10 rounded-md border bg-background px-3 text-sm"
                >
                  <option value="">— wählen —</option>
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.vorname} {p.nachname}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label>Beschreibung</Label>
                <Input name="beschreibung" defaultValue={editingPartie.beschreibung ?? ""} />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setEditingPartie(null)}>
                  Abbrechen
                </Button>
                <Button type="submit">{editingPartie.id ? "Speichern" : "Anlegen"}</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Mitarbeiter endgültig löschen — eigener Confirm-Dialog mit Eingabefeld */}
      <Dialog
        open={!!deletingProfile}
        onOpenChange={(open) => {
          if (!open) {
            setDeletingProfile(null);
            setDeleteConfirmText("");
          }
        }}
      >
        <DialogContent className="max-w-md">
          {deletingProfile && (() => {
            const p = deletingProfile;
            const fullName = `${p.vorname} ${p.nachname}`.trim() || p.email || "Mitarbeiter";
            const expected = (p.nachname || fullName).toString().trim();
            const matches = deleteConfirmText.trim() === expected;
            return (
              <>
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2 text-destructive">
                    <AlertTriangle className="h-5 w-5" />
                    Mitarbeiter endgültig löschen
                  </DialogTitle>
                </DialogHeader>
                <div className="space-y-4">
                  <div className="rounded-md border-2 border-destructive/40 bg-destructive/5 p-3 text-sm space-y-2">
                    <div>
                      <strong>{fullName}</strong>
                      {p.pers_nr && (
                        <span className="text-muted-foreground"> · Pers.-Nr. {p.pers_nr}</span>
                      )}
                    </div>
                    <div className="text-xs">
                      Beim Bestätigen werden <strong>unwiderruflich</strong> gelöscht:
                    </div>
                    <ul className="text-xs list-disc list-inside space-y-0.5">
                      <li>Profil &amp; Login-Account</li>
                      <li>Alle Stundenbuchungen</li>
                      <li>Alle Einteilungen &amp; Unterschriften</li>
                    </ul>
                  </div>

                  <div>
                    <Label htmlFor="delete-confirm" className="text-sm">
                      Tippe zur Bestätigung den Nachnamen ein:
                    </Label>
                    <div className="mt-1 mb-1.5">
                      <code className="inline-block rounded bg-muted px-2 py-1 text-base font-bold tabular-nums">
                        {expected}
                      </code>
                    </div>
                    <Input
                      id="delete-confirm"
                      autoFocus
                      autoComplete="off"
                      value={deleteConfirmText}
                      onChange={(e) => setDeleteConfirmText(e.target.value)}
                      placeholder={expected}
                      className={`h-11 ${
                        deleteConfirmText && !matches
                          ? "border-destructive focus-visible:ring-destructive"
                          : ""
                      }`}
                    />
                    {deleteConfirmText && !matches && (
                      <div className="text-xs text-destructive mt-1">
                        Eingabe stimmt nicht mit „{expected}" überein.
                      </div>
                    )}
                  </div>
                </div>
                <DialogFooter className="mt-2 gap-2 sm:gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setDeletingProfile(null);
                      setDeleteConfirmText("");
                    }}
                    disabled={deleting}
                  >
                    Abbrechen
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={!matches || deleting}
                    onClick={confirmDelete}
                  >
                    <Trash2 className="h-4 w-4 mr-1.5" />
                    {deleting ? "Lösche…" : "Endgültig löschen"}
                  </Button>
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─── Ordner-Sichtbarkeit pro Rolle ───
const ROLE_LABELS: { value: string; label: string }[] = [
  { value: "geschaeftsfuehrung", label: "Geschäftsführung" },
  { value: "buero", label: "Büro" },
  { value: "bauleiter", label: "Vorarbeiter / Polier" },
  { value: "mitarbeiter", label: "Mitarbeiter" },
];

function OrdnerVisibilitySettings() {
  const { toast } = useToast();
  const [visibility, setVisibility] = useState<Visibility>(DEFAULT_VISIBILITY);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Spalten: feste Rollen + eigene Rollen aus `rollen` (z. B. „Werkleiter“) —
  // die DB (sichtbare_ordner) liest die Liste je Rollen-Schlüssel.
  const [spalten, setSpalten] = useState(ROLE_LABELS);

  useEffect(() => {
    (supabase as any)
      .from("rollen")
      .select("schluessel, bezeichnung, sort_order")
      .order("sort_order")
      .then(({ data }: { data: unknown }) => {
        const bekannt = new Set(ROLE_LABELS.map((r) => r.value));
        const eigene = ((data as { schluessel: string; bezeichnung: string }[] | null) ?? [])
          .filter((r) => !bekannt.has(r.schluessel))
          .map((r) => ({ value: r.schluessel, label: r.bezeichnung }));
        if (eigene.length > 0) setSpalten([...ROLE_LABELS, ...eigene]);
      });
    supabase
      .from("app_settings")
      .select("value")
      .eq("key", "ordner_visibility")
      .maybeSingle()
      .then(({ data }) => {
        if (data?.value) setVisibility(data.value as Visibility);
        setLoading(false);
      });
  }, []);

  const toggle = (rolle: string, ordnerKey: OrdnerKey) => {
    setVisibility((prev) => {
      const cur = new Set(prev[rolle] ?? []);
      if (cur.has(ordnerKey)) cur.delete(ordnerKey);
      else cur.add(ordnerKey);
      return { ...prev, [rolle]: Array.from(cur) };
    });
  };

  const save = async () => {
    setSaving(true);
    const { error } = await supabase
      .from("app_settings")
      .upsert({ key: "ordner_visibility", value: visibility as any }, { onConflict: "key" });
    setSaving(false);
    if (error) {
      toast({ variant: "destructive", title: "Fehler", description: error.message });
      return;
    }
    toast({ title: "Ordner-Sichtbarkeit gespeichert" });
  };

  if (loading) return <div className="text-sm text-muted-foreground p-4">Lädt…</div>;

  return (
    <div className="space-y-3">
      <Card>
        <CardContent className="p-3 text-sm space-y-1">
          <div className="font-semibold">Welche Rolle sieht welche Ordner?</div>
          <div className="text-xs text-muted-foreground">
            Häkchen = Ordner ist beim Öffnen einer Baustelle sichtbar. Ändert nichts an
            den Dokumenten selbst — sie bleiben in der Datenbank, werden für nicht-
            sichtbare Rollen nur ausgeblendet.
          </div>
        </CardContent>
      </Card>

      <Card className="overflow-x-auto">
        <CardContent className="p-0">
          <table className="w-full text-sm">
            <thead className="bg-muted/60 sticky top-0">
              <tr>
                <th className="text-left px-3 py-2 font-semibold">Ordner</th>
                {spalten.map((r) => (
                  <th
                    key={r.value}
                    className="text-center px-2 py-2 text-[11px] font-semibold"
                  >
                    {r.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {BAUSTELLEN_ORDNER.map((o) => (
                <tr key={o.key} className="border-t hover:bg-muted/20">
                  <td className="px-3 py-1.5 flex items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 rounded-sm shrink-0"
                      style={{ background: o.color }}
                    />
                    <span className="font-medium">{o.label}</span>
                    <code className="text-[9px] text-muted-foreground ml-auto opacity-60">
                      {o.key}
                    </code>
                  </td>
                  {spalten.map((r) => {
                    const checked = (visibility[r.value] ?? []).includes(o.key);
                    return (
                      <td key={r.value} className="text-center px-2 py-1.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggle(r.value, o.key)}
                          className="h-4 w-4 cursor-pointer"
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button onClick={save} disabled={saving}>
          {saving ? "Speichert…" : "Sichtbarkeit speichern"}
        </Button>
      </div>
    </div>
  );
}
