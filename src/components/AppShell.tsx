import { Component, ReactNode, Suspense, lazy, useEffect, useRef, useState } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { bereichFuer, gedaechtnisLeeren, gemerktePosition, menueZustand, positionMerken } from "@/lib/menuGedaechtnis";
import {
  LayoutDashboard,
  CalendarDays,
  ClipboardCheck,
  ClipboardList,
  Building2,
  Users,
  Truck,
  Clock,
  Wrench,
  CalendarRange,
  ShieldCheck,
  BarChart3,
  FileSpreadsheet,
  Briefcase,
  Settings,
  LogOut,
  Smartphone,
  User as UserIcon,
  FileText,
  Mail,
  MessageSquarePlus,
  X,
  NotebookPen,
  Bell,
  Archive,
  Map as MapIcon,
} from "lucide-react";
import { InstallPromptDialog } from "./InstallPromptDialog";
import { detectPlatform } from "./InstallGuide";
import { FeedbackDialog } from "./FeedbackDialog";
import { bildschirmfotoMachen } from "@/lib/bildschirmfoto";
import {
  getCachedInstallPrompt,
  subscribeInstallPrompt,
  clearCachedInstallPrompt,
  type BeforeInstallPromptEvent,
} from "@/lib/pwaInstall";
import { useAuth } from "@/contexts/AuthContext";
import { PushEinstellungDialog } from "@/components/PushEinstellungDialog";
import { pushAboAuffrischen, pushVomKontoLoesen } from "@/lib/push";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import ChangePasswordDialog from "@/components/ChangePasswordDialog";
import { cn } from "@/lib/utils";
import { planViewer, usePlanViewer } from "@/lib/plan/planTabs";
import { usePlanSync } from "@/lib/plan/planSync";

// Plan-Viewer erst laden, wenn ein Plan offen ist (PDF-Bausteine sind groß).
const PlanViewer = lazy(() => import("@/components/plan/PlanViewer"));

/** Lässt sich der Plan-Viewer nicht laden (z. B. alte Version nach Update, kein Netz),
 *  schließt er sich — die übrige App läuft weiter. */
class PlanViewerGrenze extends Component<{ children: ReactNode }, { fehler: boolean }> {
  state = { fehler: false };
  static getDerivedStateFromError() {
    return { fehler: true };
  }
  componentDidCatch(e: Error) {
    console.error("Plan-Viewer nicht geladen:", e);
    planViewer.schliessen();
    window.setTimeout(() => this.setState({ fehler: false }), 0);
  }
  render() {
    return this.state.fehler ? null : this.props.children;
  }
}
import type { PermissionKey } from "@/lib/permissionKeys";

type NavItem = {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  /** Legacy-Group für Sichtbarkeit. Neue Items nutzen besser `perm`. */
  roles?: ("admin" | "review" | "gf" | "all")[];
  /** Permission-Key — wenn gesetzt, MUSS der User diese Permission haben.
   *  Überschreibt `roles`. */
  perm?: PermissionKey;
  /** end=true → highlight nur wenn Pfad EXAKT übereinstimmt. Default true. */
  end?: boolean;
  /**
   * Zusätzliche Bedingung für Fälle, die kein Rollenrecht sind, sondern am
   * Profil hängen — etwa `zeiterfassung_typ`: Angestellte sehen den
   * Tätigkeitsbericht, Bauarbeiter die herkömmliche Erfassung. Wird
   * ZUSÄTZLICH zu `perm` geprüft.
   */
  show?: (ctx: { istAngestellter: boolean; hasPermission: (p: PermissionKey) => boolean }) => boolean;
};

const NAV: NavItem[] = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, perm: "dashboard.view", end: true },
  { to: "/mein-tag", label: "Mein Tag", icon: ClipboardList, perm: "meintag.view", end: true },
  { to: "/arbeitsplanung", label: "Jahresplanung", icon: CalendarDays, perm: "arbeitsplanung.view", end: true },
  { to: "/tagesplanung", label: "Tagesplanung", icon: ClipboardCheck, perm: "tagesplanung.edit", end: true },
  { to: "/angebote", label: "Angebote", icon: Briefcase, perm: "angebote.view", end: false },
  { to: "/baustellen", label: "Baustellen", icon: Building2, perm: "baustellen.view", end: false },
  { to: "/plaene", label: "Pläne", icon: MapIcon, perm: "baustellen.view", end: true },
  // Angestellte erfassen im Tätigkeitsbericht, nicht hier — sonst gäbe es
  // zwei Wege zu denselben Stunden.
  { to: "/stunden", label: "Zeiterfassung", icon: Clock, perm: "stunden.view_eigene", end: true,
    show: ({ istAngestellter }) => !istAngestellter },
  { to: "/halle", label: "Halle", icon: Wrench, perm: "stunden.view_eigene", end: true,
    show: ({ istAngestellter }) => !istAngestellter },
  // Umgekehrt: der Bericht erscheint nur bei Angestellten — oder bei denen,
  // die fremde Berichte sehen dürfen (Büro, Geschäftsführung).
  { to: "/taetigkeitsbericht", label: "Tätigkeitsbericht", icon: ClipboardList, perm: "stunden.view_eigene", end: true,
    show: ({ istAngestellter, hasPermission }) =>
      istAngestellter || hasPermission("stunden.taetigkeitsbericht") },
  { to: "/stunden/auswertung", label: "Auswertung", icon: BarChart3, perm: "stunden.view_alle", end: true },
  { to: "/stundenberichte", label: "Stundenberichte", icon: FileSpreadsheet, perm: "stunden.bsb.bestaetigen", end: false },
  { to: "/taetigkeitsberichte", label: "Tätigkeitsberichte", icon: ClipboardList, perm: "stunden.taetigkeitsbericht.freigeben", end: true },
  { to: "/berichte-archiv", label: "Berichte-Archiv", icon: Archive, perm: "stunden.bsb.bestaetigen", end: true },
  { to: "/berichte", label: "Berichte", icon: FileText, perm: "berichte.view", end: false },
  { to: "/aenderungswuensche", label: "Änderungswünsche", icon: MessageSquarePlus, perm: "feedback.view_alle", end: true },
  { to: "/notizen", label: "Notizen", icon: NotebookPen, perm: "admin.view", end: true },
  // Anleitung und Kalkulator stehen bewusst nicht mehr im Menü. Die Seiten
  // gibt es weiterhin unter /anleitung und /kalkulator, sie werden nur nicht
  // mehr angeboten.
  { to: "/kalkulator/anfragen", label: "Anfragen", icon: Mail, perm: "kalkulator.anfragen_verwalten", end: true },
  { to: "/admin", label: "Verwaltung", icon: Settings, perm: "admin.view", end: false },
];

export function AppShell({ children }: { children: ReactNode }) {
  const { user, profile, role, rolleSchluessel, rolleBezeichnung, isAdmin, canReview, hasPermission, signOut, einfacheAnsicht } = useAuth();
  const navigate = useNavigate();
  const planViewerZustand = usePlanViewer();
  usePlanSync(!!user);
  useEffect(() => {
    if (user?.id) planViewer.fuerNutzer(user.id);
  }, [user?.id]);
  const [installOpen, setInstallOpen] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  /** Einmaliger Hinweis auf den neuen Feedback-Kanal (pro Gerät einmal). */
  const [feedbackHint, setFeedbackHint] = useState(false);
  /** Nativer Installations-Prompt (Chrome/Edge Desktop + Android), sobald
   *  der Browser ihn anbietet. Null = nicht verfügbar (iOS, Firefox, …). */
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as any).standalone === true;
    setIsStandalone(standalone);

    // Nativen Prompt übernehmen (evtl. schon vor Mount gecacht) + abonnieren.
    setDeferredPrompt(getCachedInstallPrompt());
    const unsub = subscribeInstallPrompt((e) => setDeferredPrompt(e));
    const onInstalled = () => setIsStandalone(true);
    window.addEventListener("appinstalled", onInstalled);

    // Feedback-Hinweis: einmal pro Gerät zeigen.
    try {
      setFeedbackHint(!localStorage.getItem("willroider:feedback-hint-v1"));
    } catch {
      /* ignore */
    }

    // Am Handy im Browser: beim ersten Anmelden gleich die Install-
    // Anleitung zeigen — passend zu Gerät und Browser, bei Android mit
    // „Jetzt installieren"-Knopf. Einmalig; „Vielleicht später" merkt sich
    // das Gerät. Am PC nur auf Klick (Büro will nicht gefragt werden).
    let timer: number | undefined;
    if (!standalone && detectPlatform() !== "desktop") {
      let schonGefragt = false;
      try {
        schonGefragt = !!localStorage.getItem("willroider:install-dismissed");
      } catch {
        /* ignore */
      }
      if (!schonGefragt) timer = window.setTimeout(() => setInstallOpen(true), 800);
    }
    return () => {
      unsub();
      window.removeEventListener("appinstalled", onInstalled);
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  const dismissFeedbackHint = () => {
    setFeedbackHint(false);
    try {
      localStorage.setItem("willroider:feedback-hint-v1", "true");
    } catch {
      /* ignore */
    }
  };

  const [feedbackBild, setFeedbackBild] = useState<string | null>(null);
  const openFeedback = async () => {
    dismissFeedbackHint();
    // ERST das Foto, DANN der Dialog — sonst wäre nur das Meldefenster
    // auf dem Bild. Ein fehlgeschlagenes Foto verhindert das Melden nicht.
    setFeedbackBild(await bildschirmfotoMachen());
    setFeedbackOpen(true);
  };

  /** Ein Klick auf „App installieren": wenn der Browser den nativen Prompt
   *  anbietet (PC-Chrome/Edge, Android), diesen direkt auslösen — sonst die
   *  Schritt-für-Schritt-Anleitung öffnen (iPhone, Firefox …). */
  const handleInstallClick = async () => {
    if (deferredPrompt) {
      try {
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        clearCachedInstallPrompt();
        setDeferredPrompt(null);
        if (choice.outcome !== "accepted") {
          // Nutzer hat abgelehnt → Anleitung als Alternative anbieten
          setInstallOpen(true);
        }
      } catch {
        setInstallOpen(true);
      }
      return;
    }
    setInstallOpen(true);
  };

  const closeInstallDialog = () => {
    setInstallOpen(false);
    try {
      localStorage.setItem("willroider:install-dismissed", "true");
    } catch {
      /* ignore */
    }
  };

  const istAngestellter = (profile as any)?.zeiterfassung_typ === "angestellter";

  // Push: ein auf diesem Gerät bestehendes Abo still mit dem Konto verknüpfen.
  const [pushOffen, setPushOffen] = useState(false);
  useEffect(() => {
    if (user?.id) void pushAboAuffrischen(user.id);
  }, [user?.id]);

  // Einfache Ansicht: nur Mein Tag, Baustellen, Pläne (offline gespeicherte), Zeiterfassung/Halle.
  const EINFACH = new Set(["/mein-tag", "/baustellen", "/plaene", "/stunden", "/halle", "/taetigkeitsbericht"]);
  const visibleNav = NAV.filter((n) => {
    if (einfacheAnsicht && !EINFACH.has(n.to)) return false;
    // Zusatzbedingung am Profil (z.B. Angestellter/Bauarbeiter) gilt immer.
    if (n.show && !n.show({ istAngestellter, hasPermission })) return false;
    // Wenn perm gesetzt: das ist die einzige Quelle der Wahrheit.
    if (n.perm) return hasPermission(n.perm);
    // Fallback: alte roles-Logik (für Items ohne perm).
    if (!n.roles || n.roles.includes("all")) return true;
    if (n.roles.includes("admin") && isAdmin) return true;
    if (n.roles.includes("review") && canReview) return true;
    if (n.roles.includes("gf") && role === "geschaeftsfuehrung") return true;
    return false;
  });

  // Letzte Position je Menüpunkt merken (E. Winkler 18.11.): wer zu einem
  // anderen Menüpunkt wechselt und zurückkommt, landet wieder dort, wo er war.
  // Tippt man auf den Menüpunkt, in dem man gerade ist, geht es zur Übersicht.
  const location = useLocation();
  const menuWurzeln = NAV.map((n) => n.to);
  const bereichRef = useRef<string | null>(null);
  useEffect(() => {
    // Seiten ohne eigenen Menüpunkt gehören zu dem, aus dem man kam (bei Wiederherstellung: im Verlaufseintrag)
    const b = bereichFuer(location.pathname, menuWurzeln) ?? menueZustand()?.bereich ?? bereichRef.current;
    if (!b) return;
    bereichRef.current = b;
    if (user?.id) positionMerken(user.id, b, location.pathname + location.search);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname, location.search, user?.id]);
  const menuKlick = (to: string) => (e: React.MouseEvent) => {
    if (!user?.id || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (to === "/") return; // Start/Dashboard immer frisch
    const jetzt = bereichFuer(location.pathname, menuWurzeln) ?? bereichRef.current;
    if (jetzt === to) return; // schon in diesem Menüpunkt → normal zur Übersicht
    const ziel = gemerktePosition(user.id, to);
    if (ziel && ziel !== to) {
      e.preventDefault();
      bereichRef.current = to;
      navigate(ziel, { state: { ausMenue: true, bereich: to } });
    }
  };

  const handleLogout = async () => {
    gedaechtnisLeeren();
    // Gerät vom Konto lösen, solange die Anmeldung noch gilt — sonst kämen
    // auf einem geteilten Tablet die Erinnerungen der vorigen Person weiter.
    await pushVomKontoLoesen();
    await signOut();
    navigate("/auth");
  };

  const fullName = profile ? `${profile.vorname} ${profile.nachname}`.trim() || profile.email : "";

  const roleLabel: Record<string, string> = {
    geschaeftsfuehrung: "Geschäftsführung",
    bauleiter: "Vorarbeiter",
    zimmermeister: "Zimmermeister",
    buero: "Büro",
    mitarbeiter: "Mitarbeiter",
  };
  // Eigene Rollen (z. B. „Werkleiter“) haben als Enum 'mitarbeiter' → Name aus `rollen`.
  const rolleSchl = rolleSchluessel ?? role;
  const rolleAnzeige = rolleSchl ? roleLabel[rolleSchl] ?? rolleBezeichnung ?? rolleSchl : null;

  return (
    <div className="min-h-screen bg-muted/30 flex">
      {/* Seitenleiste (ab lg — am iPad quer also sichtbar).
          Braucht dieselben Safe-Area-Abstände wie die Kopfzeile: In der
          installierten App zeichnet die Seite unter die Statusleiste
          (black-translucent), sonst lag das Logo unter Uhrzeit und Datum.
          Links zusätzlich gegen die runde Ecke im Querformat. */}
      <aside
        className="hidden lg:flex w-64 shrink-0 flex-col bg-card border-r"
        style={{
          paddingTop: "env(safe-area-inset-top, 0px)",
          paddingLeft: "env(safe-area-inset-left, 0px)",
          paddingBottom: "env(safe-area-inset-bottom, 0px)",
        }}
      >
        <Link
          to="/"
          className="px-4 py-4 border-b flex items-center gap-3 hover:bg-muted/40 transition-colors"
          aria-label="Zum Dashboard"
        >
          <img src="/willroider-logo.jpg" alt="Holzbau Willroider" className="h-9 w-auto shrink-0" />
          <div className="leading-tight min-w-0">
            <div className="font-semibold text-sm truncate">Holzbau Willroider</div>
            <div className="text-[11px] text-muted-foreground">Baustellenmanagement</div>
          </div>
        </Link>
        <nav className="flex-1 overflow-y-auto px-2 py-3 space-y-0.5">
          {visibleNav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end ?? true}
              onClick={menuKlick(item.to)}
              className={({ isActive }) =>
                cn(
                  "flex items-center gap-3 px-3 py-2 rounded-md text-sm transition-colors",
                  isActive
                    ? "bg-primary/10 text-primary font-medium border-l-2 border-primary -ml-px"
                    : "text-foreground hover:bg-muted border-l-2 border-transparent -ml-px"
                )
              }
            >
              <item.icon className="h-4 w-4 shrink-0" />
              <span className="truncate">{item.label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="p-3 border-t text-[11px] text-muted-foreground">
          v1.0 · Holzbau Willroider GmbH
        </div>
      </aside>

      {/* Main column */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Kopfzeile: seit viewport-fit=cover reicht die Seite bis unter die
            Statusleiste/Dynamic Island — ohne diesen Abstand läge der Titel
            in der installierten App darunter. */}
        <header
          className="bg-card border-b sticky top-0 z-30"
          style={{
            paddingTop: "env(safe-area-inset-top, 0px)",
            paddingLeft: "env(safe-area-inset-left, 0px)",
            paddingRight: "env(safe-area-inset-right, 0px)",
          }}
        >
          <div className="flex items-center justify-between px-3 sm:px-4 lg:px-6 py-3 gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Link
                to="/"
                className="lg:hidden flex items-center gap-2 min-w-0"
                aria-label="Zum Dashboard"
              >
                <img src="/willroider-logo.jpg" alt="Logo" className="h-7 w-auto shrink-0" />
                <div className="text-sm font-semibold truncate">Holzbau Willroider</div>
              </Link>
              <div className="hidden lg:block text-xs text-muted-foreground">
                Angemeldet als <span className="font-medium text-foreground">{fullName}</span>
                {rolleAnzeige ? <span> · {rolleAnzeige}</span> : null}
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              {!isStandalone && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleInstallClick}
                  title="App auf Startbildschirm installieren"
                  aria-label="App installieren"
                  className="px-2.5"
                >
                  <Smartphone className="h-4 w-4 sm:mr-1.5" />
                  <span className="hidden sm:inline">App installieren</span>
                </Button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm">
                    <UserIcon className="h-4 w-4 mr-2" />
                    <span className="hidden sm:inline">{fullName || "Account"}</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuLabel>{fullName}</DropdownMenuLabel>
                  {rolleAnzeige ? (
                    <div className="px-2 pb-2 text-xs text-muted-foreground">
                      {rolleAnzeige}
                    </div>
                  ) : null}
                  {!isStandalone && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={(e) => {
                          e.preventDefault();
                          void handleInstallClick();
                        }}
                      >
                        <Smartphone className="mr-2 h-4 w-4" />
                        <span>App installieren</span>
                      </DropdownMenuItem>
                    </>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={(e) => {
                      e.preventDefault();
                      openFeedback();
                    }}
                  >
                    <MessageSquarePlus className="mr-2 h-4 w-4" />
                    <span>Änderungswunsch senden</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={(e) => {
                      e.preventDefault();
                      setPushOffen(true);
                    }}
                  >
                    <Bell className="mr-2 h-4 w-4" />
                    <span>Benachrichtigungen</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <ChangePasswordDialog />
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={handleLogout}>
                    <LogOut className="mr-2 h-4 w-4" />
                    <span>Abmelden</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </header>

        <PushEinstellungDialog open={pushOffen} onOpenChange={setPushOffen} />

        {/* Einmaliger Hinweis auf den Feedback-Kanal — dezent, wegklickbar */}
        {feedbackHint && (
          <div className="bg-primary/5 border-b border-primary/20 px-3 sm:px-4 lg:px-6 py-2.5">
            <div className="flex items-center gap-3">
              <MessageSquarePlus className="h-5 w-5 text-primary shrink-0" />
              <div className="text-sm min-w-0 flex-1">
                <span className="font-medium">Neu: Änderungswünsche & Ideen</span>{" "}
                <span className="text-muted-foreground">
                  Verbesserungswünsche, Fehler oder Lob – jederzeit über dein
                  Konto-Menü oder hier.
                </span>
              </div>
              <Button size="sm" onClick={openFeedback} className="shrink-0 hidden sm:inline-flex">
                <MessageSquarePlus className="h-4 w-4 mr-1.5" /> Änderungswunsch senden
              </Button>
              <Button
                size="sm"
                onClick={openFeedback}
                className="shrink-0 sm:hidden px-2"
                aria-label="Änderungswunsch senden"
              >
                <MessageSquarePlus className="h-4 w-4" />
              </Button>
              <button
                onClick={dismissFeedbackHint}
                className="shrink-0 p-1.5 rounded hover:bg-muted text-muted-foreground"
                aria-label="Hinweis ausblenden"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* pb-safe-nav (index.css): Freiraum für die fixierte Leiste inkl.
            Home-Indikator-Zone, am Desktop wieder klein. */}
        {/* pt statt py: `sm:py-6` setzt AUCH padding-bottom und steht im
            gebauten CSS HINTER .pb-safe-nav — ab 640px (iPad hochkant,
            iPhone quer) gewann es und ließ nur 24px Freiraum unter einer
            ~74px hohen Leiste. Die untersten ~50px jeder Seite waren
            dadurch nicht antippbar; Tipper landeten in der Navigation. */}
        <main className="flex-1 px-3 sm:px-4 lg:px-6 pt-3 sm:pt-6 max-w-full pb-safe-nav">
          {children}
        </main>

        {/* Mobile bottom nav.
            paddingBottom: hebt die Knöpfe über die Home-Indikator-Zone. Ein
            Druck auf den untersten Bildschirmrand löst dort sonst Siri/die
            Home-Geste aus. max(…, 10px) gibt auch Geräten ohne Indikator
            (iPhone SE, Android) Luft.
            paddingLeft/Right: die abgerundeten Ecken beschneiden im Querformat
            sonst die äußeren Knöpfe. */}
        <nav
          className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-card border-t flex"
          style={{
            paddingBottom: "max(env(safe-area-inset-bottom, 0px), 10px)",
            paddingLeft: "env(safe-area-inset-left, 0px)",
            paddingRight: "env(safe-area-inset-right, 0px)",
          }}
        >
          {([
            { to: "/", label: "Start", icon: LayoutDashboard, end: true, perm: "dashboard.view" as const },
            hasPermission("arbeitsplanung.view")
              ? { to: "/arbeitsplanung", label: "Plan", icon: CalendarDays, end: false, perm: "arbeitsplanung.view" as const }
              : { to: "/mein-tag", label: "Heute", icon: ClipboardList, end: false, perm: "meintag.view" as const },
            // Angestellte erfassen im Tätigkeitsbericht — der gehört hier an
            // die Stelle der herkömmlichen Erfassung.
            istAngestellter
              ? { to: "/taetigkeitsbericht", label: "Stunden", icon: ClipboardList, end: false, perm: "stunden.view_eigene" as const }
              : { to: "/stunden", label: "Stunden", icon: Clock, end: false, perm: "stunden.view_eigene" as const },
            { to: "/berichte", label: "Berichte", icon: FileText, end: false, perm: "berichte.view" as const },
            { to: "/baustellen", label: "Baustellen", icon: Building2, end: false, perm: "baustellen.view" as const },
          ] as const)
            .filter((item) => hasPermission(item.perm))
            .map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={menuKlick(item.to)}
              className={({ isActive }) =>
                cn(
                  "flex-1 flex flex-col items-center gap-0.5 py-2 text-[10px]",
                  isActive ? "text-primary" : "text-muted-foreground"
                )
              }
            >
              <item.icon className="h-5 w-5" />
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>
      </div>

      <InstallPromptDialog open={installOpen} onClose={closeInstallDialog} />
      <FeedbackDialog open={feedbackOpen} onOpenChange={setFeedbackOpen} bildschirmfoto={feedbackBild} />
      {planViewerZustand.offen && planViewerZustand.tabs.length > 0 && (
        <PlanViewerGrenze>
          <Suspense fallback={null}>
            <PlanViewer />
          </Suspense>
        </PlanViewerGrenze>
      )}
    </div>
  );
}
