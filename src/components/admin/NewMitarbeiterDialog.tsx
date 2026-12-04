import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { edgeFunctionErrorMessage } from "@/lib/edgeError";
import type { AppRole, Database } from "@/integrations/supabase/types";
import { normalizeAtPhone } from "@/lib/phone";
import { Loader2, UserPlus } from "lucide-react";

type Partie = Database["public"]["Tables"]["partien"]["Row"];

const ROLES: { value: AppRole; label: string }[] = [
  { value: "mitarbeiter", label: "Mitarbeiter" },
  { value: "bauleiter", label: "Vorarbeiter" },
  { value: "buero", label: "Büro" },
  { value: "geschaeftsfuehrung", label: "Geschäftsführung" },
];

const ARBEITSZEITMODELLE: { value: string; label: string }[] = [
  { value: "zimmerei_sommer", label: "Zimmerei (lange/kurze Woche)" },
  { value: "fix_40h", label: "Fix 40 h (Mo–Fr 8 h)" },
  { value: "individuell", label: "Individuell (Tagesnorm)" },
];

const todayIso = () => {
  const d = new Date();
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
};

// edgeFunctionErrorMessage lebt jetzt zentral in lib/edgeError.ts —
// damit alle Aufrufer denselben echten Fehlertext bekommen.

export interface CredentialsResult {
  user_id: string;
  telefon: string | null;
  email: string | null;
  initial_password: string;
  magic_link: string | null;
  sms_status: "sent" | "skipped" | "error";
  sms_error: string | null;
  mail_status?: "sent" | "skipped" | "error";
  mail_error?: string | null;
  twilio_sid: string | null;
  vorname: string;
  nachname: string;
}

export type InviteKanal = "sms" | "email" | "beide" | "keine";

export function NewMitarbeiterDialog({
  open,
  onClose,
  partien,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  partien: Partie[];
  onCreated: (result: CredentialsResult) => void;
}) {
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);

  // Stammdaten
  const [vorname, setVorname] = useState("");
  const [nachname, setNachname] = useState("");
  const [email, setEmail] = useState("");
  const [telefon, setTelefon] = useState("");
  const [geburtsdatum, setGeburtsdatum] = useState("");

  // Rolle + Partie
  // Feste Rollen = Enum-Wert; eigene Rollen aus `rollen` (z. B. „Werkleiter“)
  // als "rolle:<id>" — die werden nach dem Anlegen per rolle_id gesetzt.
  const [rolle, setRolle] = useState<string>("mitarbeiter");
  const [eigeneRollen, setEigeneRollen] = useState<{ id: string; bezeichnung: string }[]>([]);
  const [partieId, setPartieId] = useState<string>("");
  const [isPartieleiter, setIsPartieleiter] = useState(false);

  // Konto-Start
  const [eintrittsdatum, setEintrittsdatum] = useState<string>(todayIso());
  const [beschaeftigungsgrad, setBeschaeftigungsgrad] = useState<number>(1.0);
  const [tagesnorm, setTagesnorm] = useState<number>(8.0);
  const [arbeitszeitmodell, setArbeitszeitmodell] = useState<string>("zimmerei_sommer");
  const [urlaubJahresanspruch, setUrlaubJahresanspruch] = useState<number>(25);

  // Initial-Saldi
  const [initialUrlaub, setInitialUrlaub] = useState<number>(0);
  const [initialZa, setInitialZa] = useState<number>(0);

  // Einladung
  const [inviteKanal, setInviteKanal] = useState<InviteKanal>("sms");

  const reset = () => {
    setVorname("");
    setNachname("");
    setEmail("");
    setTelefon("");
    setGeburtsdatum("");
    setRolle("mitarbeiter");
    setPartieId("");
    setIsPartieleiter(false);
    setEintrittsdatum(todayIso());
    setBeschaeftigungsgrad(1.0);
    setTagesnorm(8.0);
    setArbeitszeitmodell("zimmerei_sommer");
    setUrlaubJahresanspruch(25);
    setInitialUrlaub(0);
    setInitialZa(0);
    setInviteKanal("sms");
  };

  useEffect(() => {
    if (open) reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    (supabase as any)
      .from("rollen")
      .select("id, bezeichnung, legacy_enum, sort_order")
      .is("legacy_enum", null)
      .order("sort_order")
      .then(({ data }: { data: unknown }) => {
        setEigeneRollen(((data as { id: string; bezeichnung: string }[] | null) ?? []).map((r) => ({ id: r.id, bezeichnung: r.bezeichnung })));
      });
  }, [open]);

  const willSms = inviteKanal === "sms" || inviteKanal === "beide";
  const willMail = inviteKanal === "email" || inviteKanal === "beide";

  const telefonNorm = telefon.trim() ? normalizeAtPhone(telefon) : null;
  // Pflicht nur für die SMS-Einladung; sonst reicht eine E-Mail als Anmeldeweg.
  const telefonValid = telefon.trim() ? telefonNorm !== null : !willSms;

  const emailValid =
    !email.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const emailOk = willMail ? !!email.trim() && emailValid : emailValid;

  // Ohne Telefon UND ohne E-Mail gäbe es kein Konto zum Anmelden.
  const hatAnmeldeweg = !!telefonNorm || !!email.trim();

  const canSubmit =
    !!vorname.trim() &&
    !!nachname.trim() &&
    emailOk &&
    !!eintrittsdatum &&
    telefonValid &&
    hatAnmeldeweg &&
    !loading;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;

    setLoading(true);
    const { data, error } = await supabase.functions.invoke("admin-create-employee", {
      body: {
        vorname: vorname.trim(),
        nachname: nachname.trim(),
        email: email.trim().toLowerCase() || undefined,
        telefon: telefonNorm || undefined,
        geburtsdatum: geburtsdatum || undefined,
        rolle: rolle.startsWith("rolle:") ? "mitarbeiter" : (rolle as AppRole),
        partie_id: partieId || null,
        is_partieleiter: isPartieleiter,
        eintrittsdatum,
        beschaeftigungsgrad,
        tagesnorm_stunden: tagesnorm,
        arbeitszeitmodell,
        urlaub_jahresanspruch_tage: urlaubJahresanspruch,
        initial_urlaub_tage: initialUrlaub,
        initial_za_stunden: initialZa,
        invite_kanal: inviteKanal,
      },
    });
    setLoading(false);

    if (error) {
      toast({
        variant: "destructive",
        title: "Anlegen fehlgeschlagen",
        // Echte Fehlermeldung aus dem Response-Body statt "non-2xx status code"
        description: await edgeFunctionErrorMessage(error),
      });
      return;
    }

    if (data?.error) {
      toast({
        variant: "destructive",
        title: "Anlegen fehlgeschlagen",
        description: data.error,
      });
      return;
    }

    // Nur EINE Meldung am Ende: TOAST_LIMIT = 1 (use-toast.ts) – eine eigene
    // Warnung würde von der Erfolgsmeldung sofort verdrängt.
    let rolleWarnung = "";
    if (rolle.startsWith("rolle:") && data?.user_id) {
      const rolleId = rolle.slice("rolle:".length);
      const { data: gesetzt, error: rolleErr } = await supabase
        .from("user_roles")
        .update({ rolle_id: rolleId } as any)
        .eq("user_id", data.user_id)
        .select("user_id");
      if (rolleErr || !gesetzt || gesetzt.length === 0) {
        rolleWarnung = `Rolle nicht gesetzt – Konto ist angelegt, aber als Mitarbeiter. Bitte die Rolle in der Liste umstellen.${rolleErr ? " " + rolleErr.message : ""}`;
      }
    }

    const result: CredentialsResult = {
      user_id: data.user_id,
      telefon: data.telefon ?? telefonNorm,
      email: data.email ?? null,
      initial_password: data.initial_password,
      magic_link: data.magic_link ?? null,
      sms_status: data.sms_status ?? "skipped",
      sms_error: data.sms_error ?? null,
      mail_status: data.mail_status ?? "skipped",
      mail_error: data.mail_error ?? null,
      twilio_sid: data.twilio_sid ?? null,
      vorname: vorname.trim(),
      nachname: nachname.trim(),
    };

    const versandTeile = [
      result.sms_status === "sent"
        ? "SMS-Einladung gesendet."
        : result.sms_status === "error"
          ? `SMS-Fehler: ${result.sms_error}`
          : "",
      result.mail_status === "sent"
        ? "E-Mail-Einladung gesendet."
        : result.mail_status === "error"
          ? `E-Mail-Fehler: ${result.mail_error}`
          : "",
    ].filter(Boolean);
    const versandText = versandTeile.join(" ") || "Keine Einladung verschickt.";
    toast(
      rolleWarnung
        ? {
            variant: "destructive",
            title: `${vorname} ${nachname} angelegt – Rolle nicht gesetzt`,
            description: `${rolleWarnung} ${versandText}`,
            duration: 15000,
          }
        : {
            title: `${vorname} ${nachname} angelegt`,
            description: versandText,
          },
    );

    onCreated(result);
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !loading && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserPlus className="h-5 w-5 text-primary" />
            Neuer Mitarbeiter
          </DialogTitle>
          <DialogDescription>
            Legt ein Konto an + verschickt optional sofort eine Einladung (SMS
            und/oder E-Mail) mit Login-Link + Initial-Passwort.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={onSubmit} className="space-y-5">
          {/* 1. Stammdaten */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">
              Stammdaten
            </h3>
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="nm-vorname">Vorname *</Label>
                <Input
                  id="nm-vorname"
                  value={vorname}
                  onChange={(e) => setVorname(e.target.value)}
                  required
                  autoComplete="given-name"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="nm-nachname">Nachname *</Label>
                <Input
                  id="nm-nachname"
                  value={nachname}
                  onChange={(e) => setNachname(e.target.value)}
                  required
                  autoComplete="family-name"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="nm-tel">{willSms ? "Telefon *" : "Telefon (optional)"}</Label>
                <Input
                  id="nm-tel"
                  type="tel"
                  value={telefon}
                  onChange={(e) => setTelefon(e.target.value)}
                  required={willSms}
                  placeholder="z.B. 0664 1234567"
                  autoComplete="tel"
                />
                {telefon.trim() ? (
                  <div
                    className={`text-[11px] ${
                      telefonNorm ? "text-emerald-700" : "text-destructive"
                    }`}
                  >
                    {telefonNorm
                      ? `→ wird gespeichert als ${telefonNorm}`
                      : "Ungültiges Format"}
                  </div>
                ) : (
                  <div className="text-[11px] text-muted-foreground">
                    Anmeldename des Mitarbeiters — Pflicht bei der
                    SMS-Einladung.
                  </div>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="nm-email">{willMail ? "E-Mail *" : "E-Mail (optional)"}</Label>
                <Input
                  id="nm-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required={willMail}
                  autoComplete="email"
                  placeholder="Nur eingeben, falls echte E-Mail vorhanden"
                />
                {email.trim() && !emailValid && (
                  <div className="text-[11px] text-destructive">Ungültiges E-Mail-Format</div>
                )}
                {willMail && !email.trim() && (
                  <div className="text-[11px] text-muted-foreground">
                    Pflicht bei der E-Mail-Einladung.
                  </div>
                )}
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="nm-geb">Geburtsdatum</Label>
                <Input
                  id="nm-geb"
                  type="date"
                  value={geburtsdatum}
                  onChange={(e) => setGeburtsdatum(e.target.value)}
                />
              </div>
            </div>
          </section>

          {/* 2. Rolle + Partie */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">
              Rolle &amp; Partie
            </h3>
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="nm-rolle">Rolle</Label>
                <select
                  id="nm-rolle"
                  value={rolle}
                  onChange={(e) => setRolle(e.target.value)}
                  className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                >
                  {ROLES.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                  {eigeneRollen.map((r) => (
                    <option key={r.id} value={`rolle:${r.id}`}>
                      {r.bezeichnung}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="nm-partie">Partie</Label>
                <select
                  id="nm-partie"
                  value={partieId}
                  onChange={(e) => setPartieId(e.target.value)}
                  className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                >
                  <option value="">— keine —</option>
                  {partien.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-2 sm:col-span-2 pt-1">
                <Switch
                  id="nm-partieleiter"
                  checked={isPartieleiter}
                  onCheckedChange={setIsPartieleiter}
                />
                <Label htmlFor="nm-partieleiter" className="text-sm cursor-pointer">
                  Ist Partieleiter (Polier)
                </Label>
              </div>
            </div>
          </section>

          {/* 3. Konto-Start */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">
              Konto-Start
            </h3>
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="nm-eintritt">Eintrittsdatum *</Label>
                <Input
                  id="nm-eintritt"
                  type="date"
                  value={eintrittsdatum}
                  onChange={(e) => setEintrittsdatum(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="nm-bg">Beschäftigungsgrad</Label>
                <Input
                  id="nm-bg"
                  type="number"
                  step="0.05"
                  min="0.1"
                  max="1"
                  value={beschaeftigungsgrad}
                  onChange={(e) => setBeschaeftigungsgrad(Number(e.target.value))}
                />
                <div className="text-[11px] text-muted-foreground">
                  1.00 = 100 %, 0.50 = halbtags
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="nm-tagesnorm">Tagesnorm (h)</Label>
                <Input
                  id="nm-tagesnorm"
                  type="number"
                  step="0.5"
                  min="0"
                  value={tagesnorm}
                  onChange={(e) => setTagesnorm(Number(e.target.value))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="nm-azm">Arbeitszeitmodell</Label>
                <select
                  id="nm-azm"
                  value={arbeitszeitmodell}
                  onChange={(e) => setArbeitszeitmodell(e.target.value)}
                  className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                >
                  {ARBEITSZEITMODELLE.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="nm-urlaub">Urlaubs-Jahresanspruch (Tage)</Label>
                <Input
                  id="nm-urlaub"
                  type="number"
                  step="0.5"
                  min="0"
                  value={urlaubJahresanspruch}
                  onChange={(e) => setUrlaubJahresanspruch(Number(e.target.value))}
                />
              </div>
            </div>
          </section>

          {/* 4. Initial-Saldi */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">
              Initial-Saldi (optional)
            </h3>
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="nm-init-urlaub">Urlaubstage zum Eintritt</Label>
                <Input
                  id="nm-init-urlaub"
                  type="number"
                  step="0.5"
                  min="0"
                  value={initialUrlaub}
                  onChange={(e) => setInitialUrlaub(Number(e.target.value))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="nm-init-za">ZA-Stunden zum Eintritt</Label>
                <Input
                  id="nm-init-za"
                  type="number"
                  step="0.25"
                  value={initialZa}
                  onChange={(e) => setInitialZa(Number(e.target.value))}
                />
                <div className="text-[11px] text-muted-foreground">
                  Negative Werte = Mitarbeiter hat Schulden
                </div>
              </div>
            </div>
          </section>

          {/* 5. Einladung */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">
              Einladung
            </h3>
            <div className="space-y-1.5">
              <div className="flex rounded-md border overflow-hidden w-fit">
                {(
                  [
                    { wert: "sms" as InviteKanal, label: "SMS" },
                    { wert: "email" as InviteKanal, label: "E-Mail" },
                    { wert: "beide" as InviteKanal, label: "Beide" },
                    { wert: "keine" as InviteKanal, label: "Keine" },
                  ]
                ).map((k) => (
                  <button
                    key={k.wert}
                    type="button"
                    onClick={() => setInviteKanal(k.wert)}
                    className={
                      "px-3 h-9 text-xs font-medium transition-colors " +
                      (inviteKanal === k.wert
                        ? "bg-primary text-primary-foreground"
                        : "bg-background hover:bg-muted")
                    }
                  >
                    {k.label}
                  </button>
                ))}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {inviteKanal === "keine"
                  ? "Kein Versand — die Anmeldedaten werden nach dem Anlegen einmalig angezeigt."
                  : "Enthält Login-Anleitung + Backup-Passwort + Install-Hinweis."}
              </div>
            </div>
          </section>

          <DialogFooter className="sticky bottom-0 bg-card pt-3 border-t flex-row gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={loading}>
              Abbrechen
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {loading && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Anlegen
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
