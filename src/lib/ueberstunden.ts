/**
 * Überstunden am Monatsende (J. Maurer, 02.12.2026): „die Mitarbeiter beim
 * Stundenbericht am ende des Monats die möglichkeit haben ob sie überstunden
 * ansparen wollen oder ausbezahlt und wieviel Stunden wenn nichts ausgefüllt
 * wird gilt die hausregel ansparren bis 100Std der rest wird ausbezahlt“.
 *
 * Gespeichert am Stundenbericht Teil II (`ueberstunden_wahl`,
 * `ueberstunden_auszahlen`); gebucht wird beim Bestätigen in SQL
 * (`stunden_bericht_ueberstunden_buchen` → za_buchungen art 'auszahlung').
 */
import { fmtHNum } from "@/lib/zeiterfassung";

export const ZA_HAUSREGEL_GRENZE = 100;

export type UeberstundenWahl = "ansparen" | "auszahlen" | null;

export interface UeberstundenFelder {
  teil?: number | null;
  ueberstunden_wahl?: string | null;
  ueberstunden_auszahlen?: number | string | null;
  ueberstunden_ausbezahlt?: number | string | null;
}

/** Kurzer Text für Bericht/PDF, `null` bei Teil I. */
export function ueberstundenText(b: UeberstundenFelder | null | undefined): string | null {
  if (!b || b.teil !== 2) return null;
  let wahl: string;
  if (b.ueberstunden_wahl === "ansparen") wahl = "alle ansparen";
  else if (b.ueberstunden_wahl === "auszahlen")
    wahl = `${fmtHNum(Number(b.ueberstunden_auszahlen ?? 0))} h auszahlen`;
  else wahl = `Hausregel (bis ${ZA_HAUSREGEL_GRENZE} h ansparen, Rest auszahlen)`;
  if (b.ueberstunden_ausbezahlt !== null && b.ueberstunden_ausbezahlt !== undefined) {
    const aus = Number(b.ueberstunden_ausbezahlt);
    wahl += aus > 0 ? ` – ausbezahlt: ${fmtHNum(aus)} h (vom Zeitausgleich abgebucht)` : " – nichts ausbezahlt";
  }
  return wahl;
}
