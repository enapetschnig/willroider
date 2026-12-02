/**
 * Gemeinsame UI-Bausteine + Konstanten der Stunden-Erfassung.
 * Werden von der Vollerfassung (Stunden.tsx) UND vom Tages-Editor im
 * Baustellenstundenbericht (TagBearbeitenDialog) genutzt.
 */

import {
  Hammer,
  Sun,
  HeartPulse,
  CloudRain,
  Factory,
  Calendar,
  GraduationCap,
  BookOpen,
  Shield,
} from "lucide-react";
import type { TagStatus } from "@/integrations/supabase/types";

export const STATUS_LABELS: Record<TagStatus, string> = {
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

export const STATUS_ICONS = {
  baustelle: Hammer,
  firma: Factory,
  krank: HeartPulse,
  urlaub: Sun,
  schlechtwetter: CloudRain,
  feiertag: Calendar,
  berufsschule: GraduationCap,
  polierschule: BookOpen,
  bundesheer: Shield,
};

/** Solider Farb-Stil (Knöpfe + Badges, aktiver Zustand). */
export const STATUS_COLORS: Record<TagStatus, string> = {
  baustelle: "bg-primary text-primary-foreground border-primary",
  firma: "bg-blue-500 text-white border-blue-500",
  krank: "bg-red-500 text-white border-red-500",
  urlaub: "bg-amber-500 text-white border-amber-500",
  schlechtwetter: "bg-sky-500 text-white border-sky-500",
  feiertag: "bg-violet-500 text-white border-violet-500",
  berufsschule: "bg-teal-600 text-white border-teal-600",
  polierschule: "bg-indigo-600 text-white border-indigo-600",
  bundesheer: "bg-lime-700 text-white border-lime-700",
};

/** Outline-Stil (Top-Toggle inaktiv) — gleiche Farbe, transparenter Hintergrund. */
export const STATUS_OUTLINE: Record<TagStatus, string> = {
  baustelle: "bg-background text-primary border-primary/40",
  firma: "bg-background text-blue-700 border-blue-200",
  krank: "bg-background text-red-700 border-red-200",
  urlaub: "bg-background text-amber-700 border-amber-200",
  schlechtwetter: "bg-background text-sky-700 border-sky-200",
  feiertag: "bg-background text-violet-700 border-violet-200",
  berufsschule: "bg-background text-teal-700 border-teal-200",
  polierschule: "bg-background text-indigo-700 border-indigo-200",
  bundesheer: "bg-background text-lime-800 border-lime-200",
};

/** Linke Akzent-Border je Eintrags-Art (für Section-Karten). */
export const ART_BORDER: Record<TagStatus, string> = {
  baustelle: "border-l-primary",
  firma: "border-l-blue-500",
  krank: "border-l-red-500",
  urlaub: "border-l-amber-500",
  schlechtwetter: "border-l-sky-500",
  feiertag: "border-l-violet-500",
  berufsschule: "border-l-teal-600",
  polierschule: "border-l-indigo-600",
  bundesheer: "border-l-lime-700",
};

/** Reihenfolge, in der Art-Sections im MA-Block dargestellt werden. */
export const ART_REIHENFOLGE: TagStatus[] = [
  "baustelle",
  "firma",
  "berufsschule",
  "polierschule",
  "bundesheer",
  "urlaub",
  "krank",
  "schlechtwetter",
  "feiertag",
];

/** Auswahl für die Top-Toggles in der Stundenerfassung.
 *  Ohne Feiertag (wird automatisch vergeben) und ohne Berufsschule —
 *  die wird zentral im Abwesenheits-Fenster der Arbeitsplanung gepflegt,
 *  damit es eine Pflegestelle bleibt. Angezeigt wird sie hier trotzdem,
 *  falls der Tag schon so eingetragen ist. */
export const STATUS_OPTIONS: TagStatus[] = [
  "baustelle",
  "firma",
  "krank",
  "urlaub",
  "schlechtwetter",
];

/** Ein typisierter Eintrag im Tag eines Mitarbeiters. */
export interface EintragRow {
  key: string;
  art: TagStatus;
  /** Bei Werk-/Hallenstunden die Maschine, sonst die Baustelle. */
  baustelle_id: string | null;
  /** Nur Werk/Halle: die Baustelle, für die vorgefertigt wird. */
  ziel_baustelle_id?: string | null;
  /** Nur Baustellen-Zeilen: auf der Baustelle (Standard) oder in der Firma
   *  gearbeitet. Firma gibt kein Taggeld (Wunsch N. Gwenger 05.10.). */
  ort?: "baustelle" | "firma";
  taetigkeit_id: string | null;
  taetigkeit_freitext: string;
  stunden: number;
  notiz: string;
}

export const istArbeitArt = (art: TagStatus) =>
  art === "baustelle" || art === "firma";

/**
 * Arten, die eine Baustelle tragen: Arbeit (Baustelle/Firma) und seit
 * 02.11.2026 auch Schlechtwetter — SW gehört zur Baustelle samt Adresse
 * (J. Maurer). Zählt trotzdem nicht als Arbeitszeit und gibt kein Taggeld.
 */
export const mitBaustelleArt = (art: TagStatus) =>
  istArbeitArt(art) || art === "schlechtwetter";

/**
 * Arbeits-Zeilen (Baustelle/Firma) und Schlechtwetter ohne Baustelle bzw.
 * Kostenstelle. Ohne darf nicht gespeichert werden — außer Krank, Urlaub
 * usw. (N. Gwenger 08.10.; Schlechtwetter J. Maurer 02.11.).
 */
export const fehltKostenstelle = (r: Pick<EintragRow, "art" | "baustelle_id" | "stunden">) =>
  mitBaustelleArt(r.art) && Number(r.stunden) > 0 && !r.baustelle_id;


export const newKey = () =>
  typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);

/**
 * Raster der Stundenerfassung.
 *
 * Halbe Stunden — so wird es tatsächlich gebucht: von 423 erfassten Zeilen
 * waren 414 volle halbe Stunden. Die Schrittweite steht bewusst nur HIER,
 * vorher war die 0,25 an vier Stellen ausgeschrieben.
 */
export const STUNDEN_SCHRITT = 0.5;

/** Rundet auf das Stunden-Raster (siehe STUNDEN_SCHRITT). */
export const aufStundenRaster = (n: number) =>
  Math.round((Number(n) || 0) / STUNDEN_SCHRITT) * STUNDEN_SCHRITT;

/**
 * Liest eine getippte Stundenangabe — Komma UND Punkt sind erlaubt.
 * Liefert null, wenn daraus keine gültige Zahl wird (dann bleibt der alte
 * Wert stehen, statt still auf 0 zu springen).
 */
export function parseStunden(text: string): number | null {
  const s = text.replace(",", ".").trim();
  if (s === "") return 0;
  const v = Number(s);
  if (!Number.isFinite(v) || v < 0) return null;
  return aufStundenRaster(v);
}

/** Stundenwert für die Anzeige im Eingabefeld: deutsches Komma, 0 = leer. */
export const stundenText = (n: number): string =>
  n ? String(n).replace(".", ",") : "";

/** Eine Art-Section im MA-Block (eine pro Art bei Abwesenheiten, ggf. mehrere
 *  bei Baustelle — eine je Baustellen-Auswahl). */
export interface ArtSectionData {
  /** stabiler Render-Key */
  key: string;
  art: TagStatus;
  /** Baustelle bzw. Kostenstelle der Section (Baustelle/Firma, sonst null). */
  baustelleId: string | null;
  /** Nur Werk/Halle: die Baustelle, für die vorgefertigt wird. */
  zielBaustelleId: string | null;
  rows: EintragRow[];
}

/** Gruppiert die Einträge eines Tages in Art-Sections.
 *  - Bei `baustelle`: Gruppierung nach `baustelle_id` UND `ziel_baustelle_id`.
 *    Die Ziel-Baustelle gehört in den Schlüssel, sonst verschmölzen zwei
 *    Ziele an derselben Maschine zu einer Section und man könnte sie nicht
 *    mehr getrennt zuordnen. Zeilen mit `baustelle_id=null` bekommen je
 *    ihren eigenen Section-Key (mit ihrem `row.key`), damit zwei
 *    unausgefüllte Baustellen nicht mergen.
 *  - Bei anderen Arten: maximal eine Section pro Art. */
export function gruppiereSections(eintraege: EintragRow[]): ArtSectionData[] {
  const out: ArtSectionData[] = [];
  for (const art of ART_REIHENFOLGE) {
    if (art === "baustelle" || art === "firma") {
      // Firma hat seit 08.10. ebenfalls eine Kostenstelle je Section.
      const groups = new Map<string, EintragRow[]>();
      for (const r of eintraege.filter((e) => e.art === art)) {
        const k = r.baustelle_id
          ? `${r.baustelle_id}|${r.ziel_baustelle_id ?? ""}`
          : `null:${r.key}`;
        const arr = groups.get(k);
        if (arr) arr.push(r);
        else groups.set(k, [r]);
      }
      for (const [key, rows] of groups) {
        out.push({
          key: `${art}:${key}`,
          art,
          baustelleId: rows[0]?.baustelle_id ?? null,
          zielBaustelleId: rows[0]?.ziel_baustelle_id ?? null,
          rows,
        });
      }
    } else {
      const rows = eintraege.filter((e) => e.art === art);
      if (rows.length > 0) {
        out.push({ key: art, art, baustelleId: null, zielBaustelleId: null, rows });
      }
    }
  }
  return out;
}
