/**
 * Überstunden am Monatsende ansparen oder auszahlen (J. Maurer, 02.12.2026).
 * Nur am Stundenbericht Teil II. Der Mitarbeiter wählt, solange der Bericht
 * offen ist; die Verwaltung kann bis zur Bestätigung ändern. Gebucht wird
 * beim Bestätigen (SQL), siehe `lib/ueberstunden.ts`.
 */
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { ueberstundenText, ZA_HAUSREGEL_GRENZE, type UeberstundenFelder } from "@/lib/ueberstunden";

type Auswahl = "hausregel" | "ansparen" | "auszahlen";

interface Props {
  bericht: UeberstundenFelder & { id: string };
  bearbeitbar: boolean;
  /** Meldet, ob eine Auswahl noch nicht gespeichert ist (Auszahlen ohne Stunden). */
  onUngespeichert?: (offen: boolean) => void;
}

function ausBericht(b: UeberstundenFelder): Auswahl {
  return b.ueberstunden_wahl === "ansparen" || b.ueberstunden_wahl === "auszahlen"
    ? b.ueberstunden_wahl
    : "hausregel";
}

export function UeberstundenWahlCard({ bericht, bearbeitbar, onUngespeichert }: Props) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [auswahl, setAuswahl] = useState<Auswahl>(ausBericht(bericht));
  const [stunden, setStunden] = useState<string>(
    bericht.ueberstunden_auszahlen != null ? String(bericht.ueberstunden_auszahlen).replace(".", ",") : "",
  );
  const [busy, setBusy] = useState(false);

  // Neu geladener Bericht (anderer Bericht / nach Speichern) → Felder nachziehen
  useEffect(() => {
    setAuswahl(ausBericht(bericht));
    setStunden(
      bericht.ueberstunden_auszahlen != null ? String(bericht.ueberstunden_auszahlen).replace(".", ",") : "",
    );
  }, [bericht.id, bericht.ueberstunden_wahl, bericht.ueberstunden_auszahlen]);

  const gespeichert = ausBericht(bericht);
  const gespeichertStunden = bericht.ueberstunden_auszahlen != null ? Number(bericht.ueberstunden_auszahlen) : null;
  const stundenZahl = Number(stunden.replace(",", "."));
  const ungespeichert =
    auswahl !== gespeichert ||
    (auswahl === "auszahlen" && (!Number.isFinite(stundenZahl) || stundenZahl !== gespeichertStunden));

  useEffect(() => {
    onUngespeichert?.(bearbeitbar && ungespeichert);
  }, [bearbeitbar, ungespeichert, onUngespeichert]);

  if (bericht.teil !== 2) return null;

  const speichern = async (a: Auswahl, std: string) => {
    const zahl = Number(std.replace(",", "."));
    if (a === "auszahlen" && (!Number.isFinite(zahl) || zahl <= 0)) return; // erst mit Stunden
    setBusy(true);
    try {
      const { error } = await (supabase as any).rpc("stunden_bericht_ueberstunden_wahl", {
        p_id: bericht.id,
        p_wahl: a === "hausregel" ? null : a,
        p_stunden: a === "auszahlen" ? zahl : null,
      });
      if (error) throw error;
      await qc.invalidateQueries({ queryKey: ["stunden_bericht", bericht.id] });
    } catch (e) {
      toast({ variant: "destructive", title: "Nicht gespeichert", description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const optionen: { wert: Auswahl; titel: string; text: string }[] = [
    {
      wert: "hausregel",
      titel: "Hausregel",
      text: `Bis ${ZA_HAUSREGEL_GRENZE} Std. ansparen, der Rest wird ausbezahlt`,
    },
    { wert: "ansparen", titel: "Alle ansparen", text: "Überstunden bleiben am Zeitausgleich" },
    { wert: "auszahlen", titel: "Auszahlen", text: "So viele Stunden auszahlen:" },
  ];

  return (
    <Card data-testid="ueberstunden-wahl">
      <CardContent className="p-4 space-y-2">
        <div className="text-xs font-semibold uppercase text-muted-foreground">
          Überstunden (Monatsende)
        </div>
        {!bearbeitbar ? (
          <div className="text-sm" data-testid="ueberstunden-text">{ueberstundenText(bericht)}</div>
        ) : (
          <>
            <div className="text-xs text-muted-foreground">
              Ansparen oder auszahlen? Wählst du nichts, gilt die Hausregel.
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              {optionen.map((o) => (
                <div
                  key={o.wert}
                  className={`rounded-md border p-2 text-sm ${
                    auswahl === o.wert ? "border-primary bg-primary/5" : ""
                  }`}
                >
                  <label className="block cursor-pointer">
                  <div className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="ueberstunden_wahl"
                      value={o.wert}
                      checked={auswahl === o.wert}
                      disabled={busy}
                      onChange={() => {
                        setAuswahl(o.wert);
                        void speichern(o.wert, stunden);
                      }}
                    />
                    <span className="font-medium">{o.titel}</span>
                  </div>
                  <div className="text-[11px] text-muted-foreground mt-0.5">{o.text}</div>
                  </label>
                  {o.wert === "auszahlen" && auswahl === "auszahlen" && (
                    <div className="flex items-center gap-2 mt-1.5">
                      <Input
                        inputMode="decimal"
                        aria-label="Stunden auszahlen"
                        className="h-8 w-24"
                        value={stunden}
                        placeholder="z. B. 20"
                        onChange={(e) => setStunden(e.target.value)}
                        onBlur={() => void speichern("auszahlen", stunden)}
                      />
                      <span className="text-xs">Std.</span>
                      {ungespeichert && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void speichern("auszahlen", stunden)}
                        >
                          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : "Speichern"}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
            {auswahl === "auszahlen" && ungespeichert && (
              <div className="text-[11px] text-amber-700">Bitte die Stunden zum Auszahlen eintragen.</div>
            )}
            <div className="text-[11px] text-muted-foreground">
              Ausbezahlt wird höchstens, was am Zeitausgleich-Konto steht. Gebucht wird, wenn das Büro den Bericht bestätigt.
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
