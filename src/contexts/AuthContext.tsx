import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Session, User } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import type { AppRole } from "@/integrations/supabase/types";
import type { PermissionKey } from "@/lib/permissionKeys";

type Profile = {
  id: string;
  vorname: string;
  nachname: string;
  email: string | null;
  is_active: boolean | null;
  is_partieleiter: boolean | null;
  partie_id: string | null;
  pers_nr: string | null;
  ordner_sichtbar?: string[] | null;
};

type AuthContextValue = {
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  /** Archiviert, aber mit Testzugang (Tabelle testzugaenge) — darf trotzdem hinein. */
  testzugang: boolean;
  /** Legacy: ENUM-basierte Rolle. Wird automatisch synchron gehalten,
   *  bleibt aber NICHT die primäre Quelle. */
  role: AppRole | null;
  /** Schlüssel der Rolle aus `rollen` (auch eigene Rollen wie „werkleiter“). */
  rolleSchluessel: string | null;
  /** Anzeigename der Rolle aus `rollen` (z. B. „Werkleiter“). */
  rolleBezeichnung: string | null;
  loading: boolean;
  /** Permissions aus my_permissions()-RPC. Wenn permissionsLoaded=true,
   *  kann sich der Aufrufer auf die abgeleiteten Flags verlassen. */
  permissions: Set<PermissionKey>;
  permissionsLoaded: boolean;
  hasPermission: (key: PermissionKey) => boolean;
  /** Legacy-Flags — werden ab sofort aus Permissions berechnet. */
  isAdmin: boolean;
  isPolier: boolean;
  einfacheAnsicht: boolean;
  canPlan: boolean;
  canReview: boolean;
  canCreateBaustelle: boolean;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
  refreshPermissions: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

/** Gespeicherte Anmeldung aus dem Browser — nur für den Start ohne Netz. */
function gespeicherteSitzung(): Session | null {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) ?? "";
      if (k.startsWith("sb-") && k.endsWith("-auth-token")) {
        const v = JSON.parse(localStorage.getItem(k) ?? "null");
        if (v?.user?.id && v?.access_token) return v as Session;
      }
    }
  } catch {
    /* nichts */
  }
  return null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [testzugang, setTestzugang] = useState(false);
  const [role, setRole] = useState<AppRole | null>(null);
  const [rolleSchluessel, setRolleSchluessel] = useState<string | null>(null);
  const [rolleBezeichnung, setRolleBezeichnung] = useState<string | null>(null);
  const [permissions, setPermissions] = useState<Set<PermissionKey>>(() => new Set());
  const [permissionsLoaded, setPermissionsLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const realtimeRef = useRef<ReturnType<typeof supabase.channel> | null>(null);

  const loadPermissions = useCallback(async () => {
    // Ein transienter RPC-Fehler (Netzwerk, Token-Refresh-Race) darf NICHT
    // als "User hat keine Rechte" enden — sonst redirecten alle Route-
    // Guards zur leeren Startseite. Bis zu 3 Versuche mit Backoff; erst
    // wenn alle scheitern, markieren wir geladen (mit leerem Set als
    // Least-Privilege-Fallback) und loggen laut.
    for (let attempt = 1; attempt <= 3; attempt++) {
      const { data, error } = await (supabase.rpc as any)("my_permissions");
      if (!error) {
        setPermissions(new Set((data ?? []) as PermissionKey[]));
        setPermissionsLoaded(true);
        return;
      }
      console.warn(
        `[AuthContext] my_permissions failed (Versuch ${attempt}/3):`,
        error.message,
      );
      if (attempt < 3) {
        await new Promise((r) => window.setTimeout(r, attempt * 700));
      }
    }
    setPermissions(new Set());
    setPermissionsLoaded(true);
  }, []);

  const loadProfile = useCallback(async (userId: string) => {
    const [{ data: prof }, { data: roleData }] = await Promise.all([
      supabase
        .from("profiles")
        // zeiterfassung_typ steuert die Sichtbarkeit des Tätigkeitsberichts
        // in der Seitenleiste — es fehlte hier, wodurch istAngestellter für
        // ALLE false war. Aufgefallen erst, als das Büro das Fremdzugriffs-
        // Recht verlor und die zweite Hälfte der Bedingung allein trug.
        .select(
          "id, vorname, nachname, email, is_active, is_partieleiter, partie_id, pers_nr, zeiterfassung_typ, fahrtenbuch_kennzeichen, ordner_sichtbar",
        )
        .eq("id", userId)
        .maybeSingle(),
      supabase.from("user_roles").select("role, rollen:rolle_id(schluessel, bezeichnung)").eq("user_id", userId).maybeSingle(),
    ]);
    // Gleiches Profil → gleiches Objekt behalten. Sonst lädt jede Seite,
    // die am Profil hängt, bei jeder Token-Erneuerung neu — am Handy passiert
    // das beim Zurückkommen aus der Kamera, und offene Formulare (z. B. die
    // Krankmeldung) verschwanden mitten im Ausfüllen (J. Maurer 29.09.).
    const neuProf = (prof as unknown as Profile) ?? null;
    // Testzugang nur bei archivierten Konten nachfragen — und VOR dem Setzen
    // des Profils, sonst schickt ProtectedRoute kurz auf „/registriert“.
    const test = neuProf && !neuProf.is_active
      ? (await (supabase.rpc as any)("hat_testzugang")).data === true
      : false;
    setTestzugang(test);
    setProfile((alt) => (JSON.stringify(alt) === JSON.stringify(neuProf) ? alt : neuProf));
    setRole((roleData?.role as AppRole) ?? null);
    setRolleSchluessel(((roleData as any)?.rollen?.schluessel as string | undefined) ?? (roleData?.role as string | undefined) ?? null);
    setRolleBezeichnung(((roleData as any)?.rollen?.bezeichnung as string | undefined) ?? null);
    await loadPermissions();
  }, [loadPermissions]);

  // Initial-Load + Auth-State-Changes
  useEffect(() => {
    let mounted = true;
    // Wann für wen zuletzt Profil/Rolle/Rechte geladen wurden.
    let zuletzt: { id: string; zeit: number } | null = null;
    const handle = async (sitzung: Session | null, ereignis?: string) => {
      if (!mounted) return;
      let s = sitzung;
      // Ohne Netz kann supabase-js einen abgelaufenen Zugang nicht erneuern
      // und meldet „keine Sitzung“. Dann mit der gespeicherten Anmeldung
      // weiterarbeiten (z. B. offline gespeicherte Pläne auf der Baustelle,
      // S. Egger 18.11.2026); mit Netz erneuert supabase-js sie wie gewohnt.
      if (!s && !navigator.onLine) s = gespeicherteSitzung();
      setSession(s);
      // Dieselbe Person → dasselbe user-Objekt (siehe loadProfile).
      setUser((alt) => (alt && s?.user && alt.id === s.user.id ? alt : s?.user ?? null));
      if (s?.user) {
        // Bei einer Token-Erneuerung derselben Person höchstens einmal pro
        // Minute neu laden. Geht die Uhr am Gerät vor, hält supabase-js jedes
        // frische Token sofort für abgelaufen: jedes Neuladen löste die nächste
        // Erneuerung aus – Schleife mit ~10 Erneuerungen/s, dann 429 und
        // Abfragen ohne Anmeldung (Mac, 17.11.2026).
        const jetzt = Date.now();
        const kurzVorher =
          ereignis === "TOKEN_REFRESHED" &&
          zuletzt?.id === s.user.id &&
          Math.abs(jetzt - zuletzt.zeit) < 60_000;
        // Ohne Netz würde jede Abfrage auf die Token-Erneuerung warten —
        // Profil/Rechte dann erst laden, wenn wieder Netz da ist (TOKEN_REFRESHED).
        if (!kurzVorher && navigator.onLine) {
          zuletzt = { id: s.user.id, zeit: jetzt };
          await loadProfile(s.user.id);
        }
      } else {
        zuletzt = null;
        setProfile(null);
        setTestzugang(false);
        setRole(null);
        setRolleSchluessel(null);
        setRolleBezeichnung(null);
        setPermissions(new Set());
        setPermissionsLoaded(true);
      }
      setLoading(false);
    };
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((ereignis, s) => {
      window.setTimeout(() => void handle(s, ereignis), 0);
    });
    // Ohne Netz hängt getSession bei abgelaufenem Zugang in Wiederholungen —
    // nach 2,5 s mit der gespeicherten Anmeldung starten.
    let erstLadung = false;
    const offlineStart = !navigator.onLine
      ? window.setTimeout(() => {
          if (!erstLadung) void handle(gespeicherteSitzung());
        }, 2500)
      : null;
    supabase.auth.getSession().then(({ data: { session } }) => {
      erstLadung = true;
      if (offlineStart) window.clearTimeout(offlineStart);
      void handle(session);
    });
    return () => {
      mounted = false;
      if (offlineStart) window.clearTimeout(offlineStart);
      subscription.unsubscribe();
    };
  }, [loadProfile]);

  // App ohne Netz gestartet → Profil/Rechte fehlen noch; sobald Netz da ist nachladen.
  useEffect(() => {
    if (!user || profile) return;
    const online = () => void loadProfile(user.id);
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, [user, profile, loadProfile]);

  // Realtime: Permissions reloaden wenn user_roles oder
  // rollen_berechtigungen sich ändern.
  useEffect(() => {
    if (!user) return;
    if (realtimeRef.current) {
      void supabase.removeChannel(realtimeRef.current);
      realtimeRef.current = null;
    }
    const ch = supabase
      .channel(`auth-perms:${user.id}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "user_roles", filter: `user_id=eq.${user.id}` },
        () => void loadPermissions(),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "rollen_berechtigungen" },
        () => void loadPermissions(),
      )
      .subscribe();
    realtimeRef.current = ch;
    return () => {
      if (realtimeRef.current) {
        void supabase.removeChannel(realtimeRef.current);
        realtimeRef.current = null;
      }
    };
  }, [user, loadPermissions]);

  const signOut = async () => {
    await supabase.auth.signOut({ scope: "local" });
    setProfile(null);
    setTestzugang(false);
    setRole(null);
    setRolleSchluessel(null);
    setRolleBezeichnung(null);
    setPermissions(new Set());
  };

  const refresh = async () => {
    if (user) await loadProfile(user.id);
  };

  const refreshPermissions = useCallback(async () => {
    if (user) await loadPermissions();
  }, [user, loadPermissions]);

  const hasPermission = useCallback(
    (key: PermissionKey) => permissions.has(key),
    [permissions],
  );

  // Legacy-Flags aus Permissions ableiten (Backward-Compat für ~180
  // Frontend-Stellen). Wenn Permissions noch nicht geladen sind,
  // fallback auf konservatives FALSE (außer im Loading-State).
  const isAdmin = useMemo(() => {
    if (!permissionsLoaded) {
      // während Loading: alter Pfad über ENUM, damit der UI-State
      // nicht kurz auf "kein Admin" springt
      return role === "geschaeftsfuehrung" || role === "buero" || role === "bauleiter";
    }
    return permissions.has("system.admin_panel" as PermissionKey) || permissions.has("admin.view" as PermissionKey);
  }, [permissionsLoaded, permissions, role]);

  const canReview = useMemo(() => {
    if (!permissionsLoaded) return isAdmin || role === "zimmermeister";
    return (
      permissions.has("stunden.freigeben_zm" as PermissionKey) ||
      permissions.has("stunden.freigeben_buero" as PermissionKey)
    );
  }, [permissionsLoaded, permissions, isAdmin, role]);

  const canPlan = useMemo(() => {
    if (!permissionsLoaded) return isAdmin;
    return (
      permissions.has("arbeitsplanung.edit" as PermissionKey) ||
      permissions.has("tagesplanung.edit" as PermissionKey)
    );
  }, [permissionsLoaded, permissions, isAdmin]);

  const canCreateBaustelle = useMemo(() => {
    if (!permissionsLoaded) return isAdmin || !!profile?.is_partieleiter;
    return permissions.has("baustellen.create" as PermissionKey);
  }, [permissionsLoaded, permissions, isAdmin, profile?.is_partieleiter]);

  const isPolier = !!profile?.is_partieleiter;
  // Mitarbeiter ohne erweiterte Rechte bekommen die einfache Handyansicht:
  // Start = Mein Tag, kurzes Menü. Polier, Büro, GF behalten alles.
  // Eigene Rollen (z. B. „Werkleiter“) haben als Enum-Basis 'mitarbeiter' —
  // maßgeblich ist der Schlüssel aus `rollen`, sonst bekämen sie das kurze Menü.
  const einfacheAnsicht = (rolleSchluessel ?? role) === "mitarbeiter" && !isAdmin && !isPolier;

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      user,
      profile,
      testzugang,
      role,
      rolleSchluessel,
      rolleBezeichnung,
      loading,
      permissions,
      permissionsLoaded,
      hasPermission,
      isAdmin,
      isPolier,
      einfacheAnsicht,
      canPlan,
      canReview,
      canCreateBaustelle,
      signOut,
      refresh,
      refreshPermissions,
    }),
    [
      session, user, profile, testzugang, role, rolleSchluessel, rolleBezeichnung, loading,
      permissions, permissionsLoaded, hasPermission,
      isAdmin, isPolier, einfacheAnsicht, canPlan, canReview, canCreateBaustelle,
      refreshPermissions,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
