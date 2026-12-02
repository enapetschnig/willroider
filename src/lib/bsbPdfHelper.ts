/**
 * Lädt einen einzelnen Baustellenstundenbericht inkl. aller Daten und
 * baut daraus das PDF — gemeinsam genutzt von der Detail-Seite (für
 * Download/Vorschau) und vom Versand-Dialog (Vorschau + Mail-Anhang).
 */

import { supabase } from "@/integrations/supabase/client";
import { localIso } from "@/lib/dateFmt";
import { fmtHNum } from "@/lib/zeiterfassung";
import {
  geaenderteTage,
  type BerichtSnapshot,
} from "@/lib/stundenBerichtDiff";
import { aggregiereFahrtgeld, aggregiereZulagen, zusatzZeilenJeTag } from "@/lib/stundenAggregation";
import {
  makeBaustellenstundenberichtPdf,
  type BsbPdfRow,
} from "@/lib/baustellenstundenberichtPdf";
import type { StundenTagFull } from "@/hooks/useStundenTag";
import type { TagStatus } from "@/integrations/supabase/types";
import { feiertagAt } from "@/lib/feiertage";
import { ueberstundenText } from "@/lib/ueberstunden";

const WD = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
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

/** Baustelle mit Adresse — so steht Schlechtwetter am Bericht (J. Maurer 02.11.). */
export interface BaustelleMitAdresse {
  bvh_name?: string | null;
  kostenstelle?: string | null;
  baustellen_adresse?: string | null;
  plz?: string | null;
  ort?: string | null;
}

/** „Schlechtwetter – Nockresort, Maibrunnenweg 25, 9546 Bad Kleinkirchheim“ */
export function schlechtwetterLabel(b: BaustelleMitAdresse | null | undefined): string {
  if (!b) return "Schlechtwetter";
  const ortZeile = [b.plz, b.ort].map((x) => (x ?? "").trim()).filter(Boolean).join(" ");
  const teile = [b.bvh_name, b.baustellen_adresse, ortZeile]
    .map((x) => (x ?? "").trim())
    .filter(Boolean);
  return teile.length ? `Schlechtwetter – ${teile.join(", ")}` : "Schlechtwetter";
}

/** Sonn- und Feiertage sind am Bericht hervorgehoben (J. Maurer 02.11.). */
export function tagInfo(d: Date): { wd: string; frei: boolean; sonnFeiertag: boolean; feiertag: string | null } {
  const dow = d.getDay();
  const fei = feiertagAt(localIso(d));
  return {
    wd: fei ? "Fei" : WD[dow],
    frei: dow === 0 || dow === 6 || !!fei,
    sonnFeiertag: dow === 0 || !!fei,
    feiertag: fei?.name ?? null,
  };
}

export interface RasterRow {
  key: string;
  art: TagStatus;
  label: string;
  kostenstelle: string;
  perDay: Map<string, number>;
}

/** Baustelle x Tag-Raster des Berichts — gemeinsam für Seite und PDF.
 *  `firmaAlsBaustelle` (Ausnahmeregelung je Person, J. Maurer 02.12.2026:
 *  „Bei Krainer Oberrauner und Nicolitsch ist immer Baustelle auf dem Bericht
 *  einzutragen“): Firma-Stunden auf einer Baustellen-Kostenstelle stehen als
 *  Baustelle (ohne „(in der Firma)“), interne Kostenstellen bleiben. */
export function baueRasterZeilen(
  tage: StundenTagFull[],
  baustelleMap: Map<string, any>,
  firmaAlsBaustelle = false,
): RasterRow[] {
  const rowsMap = new Map<string, RasterRow>();
  for (const t of tage) {
    for (const e of t.taetigkeiten as any[]) {
      let key: string;
      let label: string;
      let kst = "";
      let art: TagStatus = e.art;
      if (e.art === "baustelle") {
        // Werk-Stunden laufen auf die Baustelle, für die vorgefertigt
        // wurde; die Maschine steht in Klammern dahinter.
        const zielId = e.ziel_baustelle_id ?? e.baustelle_id;
        // In der Firma gearbeitet: eigene Zeile (N. Gwenger 05.10.).
        const inFirma = e.ort === "firma" && !firmaAlsBaustelle;
        key = `b:${zielId ?? "none"}${inFirma ? "|firma" : ""}`;
        const b = zielId ? baustelleMap.get(zielId) : null;
        label = b?.bvh_name ?? "Baustelle";
        kst = b?.kostenstelle ?? "";
        if (e.ziel_baustelle_id && e.baustelle_id) {
          const mName = baustelleMap.get(e.baustelle_id)?.bvh_name;
          if (mName) label = `${label} (${mName})`;
        }
        if (inFirma) label = `${label} (in der Firma)`;
      } else if (e.art === "firma" && e.baustelle_id) {
        // Firma mit Kostenstelle (N. Gwenger 08.10.): interne Kostenstelle
        // unter ihrem Namen, Baustelle als „… (in der Firma)“.
        const b = baustelleMap.get(e.baustelle_id);
        const intern = b?.kategorie === "intern";
        if (!intern && firmaAlsBaustelle) {
          key = `b:${e.baustelle_id}`;
          label = b?.bvh_name ?? "Baustelle";
          art = "baustelle";
        } else {
          key = intern ? `b:${e.baustelle_id}` : `b:${e.baustelle_id}|firma`;
          label = b?.bvh_name ?? "Firma";
          if (!intern) label = `${label} (in der Firma)`;
        }
        kst = b?.kostenstelle ?? "";
      } else if (e.art === "firma") {
        key = "firma";
        label = "Firma";
      } else if (e.art === "schlechtwetter" && e.baustelle_id) {
        // Schlechtwetter gehört zur Baustelle, mit Adresse (J. Maurer 02.11.).
        const b = baustelleMap.get(e.baustelle_id);
        key = `sw:${e.baustelle_id}`;
        label = schlechtwetterLabel(b as BaustelleMitAdresse);
        kst = b?.kostenstelle ?? "";
      } else {
        key = e.art;
        label = STATUS_LABEL[e.art as TagStatus];
      }
      let row = rowsMap.get(key);
      if (!row) {
        row = { key, art, label, kostenstelle: kst, perDay: new Map() };
        rowsMap.set(key, row);
      }
      row.perDay.set(
        t.tag.datum,
        (row.perDay.get(t.tag.datum) ?? 0) + Number(e.stunden || 0),
      );
    }
  }
  return [...rowsMap.values()].sort(
    (a, b) =>
      ART_ORDER[a.art] - ART_ORDER[b.art] || a.label.localeCompare(b.label),
  );
}

export interface BuildBerichtPdfResult {
  doc: import("jspdf").default;
  fileName: string;
  maName: string;
}

export interface BuildBerichtPdfOptions {
  /** Wenn beim Versand die frisch unterschriebene Büro-Signatur noch
   *  nicht in der DB steht (wird erst beim selben Versand-Schritt
   *  persistiert), kann sie hier übergeben werden — das PDF zeigt
   *  sie dann sofort im „geprüft"-Bereich. */
  bueroSignaturOverride?: string;
}

/** Hauptfunktion: nimmt eine `stunden_berichte.id` und liefert das fertige
 *  PDF + den vorgeschlagenen Dateinamen + den Mitarbeiter-Namen. */
export async function buildBerichtPdf(
  berichtId: string,
  opts: BuildBerichtPdfOptions = {},
): Promise<BuildBerichtPdfResult> {
  // 1) Bericht inkl. MA + Aenderungen
  const { data: bRaw, error: bErr } = await supabase
    .from("stunden_berichte")
    .select(
      `*, mitarbeiter:profiles!mitarbeiter_id(id, vorname, nachname, pers_nr, bsb_firma_als_baustelle)`,
    )
    .eq("id", berichtId)
    .single();
  if (bErr) throw bErr;
  const bericht = bRaw as any;

  // 2) Eintritt steht nicht mehr am Bericht — die Daten stimmen nicht
  //    (J. Maurer 02.11.).

  // 3) Tage + Taetigkeiten + Zulagen + Fahrt
  const { data: tageRaw, error: tErr } = await supabase
    .from("stunden_tage")
    .select(
      `*,
       taetigkeiten:stunden_taetigkeiten(*),
       zulagen:stunden_zulagen(*),
       fahrt:stunden_fahrt(*)`,
    )
    .eq("mitarbeiter_id", bericht.mitarbeiter_id)
    .gte("datum", bericht.von_datum)
    .lte("datum", bericht.bis_datum)
    .order("datum");
  if (tErr) throw tErr;
  const tage: StundenTagFull[] = (tageRaw ?? []).map((t: any) => ({
    tag: t,
    taetigkeiten: t.taetigkeiten ?? [],
    zulagen: t.zulagen ?? [],
    fahrt: Array.isArray(t.fahrt) ? t.fahrt[0] ?? null : t.fahrt ?? null,
  }));

  // 4) Baustellen-Map
  const { data: bs } = await supabase
    .from("baustellen")
    .select("id, bvh_name, kostenstelle, kategorie, baustellen_adresse, plz, ort");
  const baustelleMap = new Map(
    ((bs as any[]) ?? []).map((b) => [b.id as string, b]),
  );

  // 5) Zulagen-Typen
  const { data: zt } = await supabase
    .from("zulagen_typen")
    .select("id, bezeichnung");

  // 6) Raster aufbauen (Baustelle x Tag)
  const periodeTage: {
    iso: string;
    tag: number;
    wd: string;
    frei: boolean;
    sonnFeiertag: boolean;
  }[] = [];
  const d = new Date(bericht.von_datum + "T00:00:00");
  const end = new Date(bericht.bis_datum + "T00:00:00");
  while (d <= end) {
    const info = tagInfo(d);
    periodeTage.push({
      iso: localIso(d),
      tag: d.getDate(),
      wd: info.wd,
      frei: info.frei,
      sonnFeiertag: info.sonnFeiertag,
    });
    d.setDate(d.getDate() + 1);
  }

  const rows = baueRasterZeilen(
    tage,
    baustelleMap as Map<string, any>,
    !!bericht.mitarbeiter?.bsb_firma_als_baustelle,
  );

  // 7) Diff + Zulagen-Aggregation
  const geaendert = geaenderteTage(
    bericht.snapshot as BerichtSnapshot | undefined,
    tage,
    bericht.status,
  );
  const zulagenAgg = aggregiereZulagen(tage, (zt as any[]) ?? []);
  const fahrtgeldAgg = aggregiereFahrtgeld(tage);
  const zusatz = zusatzZeilenJeTag(tage, (zt as any[]) ?? []);

  // 8) BsbPdfInput zusammenbauen (gleicher Code-Pfad wie StundenBericht.tsx)
  const pdfRows: BsbPdfRow[] = rows.map((row) => {
    const arbeit = row.art === "baustelle" || row.art === "firma";
    return {
      kostenstelle: row.kostenstelle,
      baustelle: row.label,
      zellen: periodeTage.map((d) => {
        const v = row.perDay.get(d.iso);
        return v === undefined
          ? ""
          : arbeit
            ? fmtHNum(v)
            : (ABWESEND_KUERZEL[row.art] ?? "✓");
      }),
      summe: arbeit
        ? fmtHNum([...row.perDay.values()].reduce((s, v) => s + v, 0))
        : "",
    };
  });
  const summenZeile = periodeTage.map((dd) => {
    let s = 0;
    for (const r of rows) {
      if (r.art === "baustelle" || r.art === "firma")
        s += r.perDay.get(dd.iso) ?? 0;
    }
    return s > 0 ? fmtHNum(s) : "";
  });
  const summeGesamt = fmtHNum(
    rows
      .filter((r) => r.art === "baustelle" || r.art === "firma")
      .reduce(
        (s, r) => s + [...r.perDay.values()].reduce((a, v) => a + v, 0),
        0,
      ),
  );

  const monatName = new Date(
    bericht.jahr,
    bericht.monat - 1,
    1,
  ).toLocaleDateString("de-AT", { month: "long" });
  const maName = bericht.mitarbeiter
    ? `${bericht.mitarbeiter.vorname ?? ""} ${bericht.mitarbeiter.nachname ?? ""}`.trim()
    : "Mitarbeiter";

  const doc = await makeBaustellenstundenberichtPdf({
    teilLabel:
      bericht.teil === 1
        ? "Teil I v. 1. bis 16."
        : "Teil II v. 17. bis Monatsende",
    monat: monatName,
    jahr: bericht.jahr,
    name: maName,
    persNr: bericht.mitarbeiter?.pers_nr ?? "",
    austritt: "",
    tage: periodeTage.map((d) => d.tag),
    wochentage: periodeTage.map((d) => d.wd),
    sonnFeiertage: periodeTage.map((d) => d.sonnFeiertag),
    samstage: periodeTage.map((d) => d.frei && !d.sonnFeiertag),
    tageIso: periodeTage.map((d) => d.iso),
    geaendert,
    geprueft:
      bericht.status === "bestaetigt" || bericht.status === "versendet",
    rows: pdfRows,
    summenZeile,
    summeGesamt,
    zulagen: [
      ...zulagenAgg.map(
        (z) => `${z.bezeichnung} ${fmtHNum(z.summe_stunden)} h`,
      ),
      ...(fahrtgeldAgg.stunden > 0
        ? [`Fahrtgeld ${fmtHNum(fahrtgeldAgg.stunden)} h`]
        : []),
    ],
    ueberstunden: ueberstundenText(bericht),
    zusatzZeilen: zusatz.map((z) => ({
      label: z.label,
      zellen: periodeTage.map((d) => {
        const v = z.perDay.get(d.iso);
        // Immer Stunden, kein „x“ (J. Maurer, 20.11.2026)
        return v === undefined ? "" : fmtHNum(v);
      }),
      summe: z.summe > 0 ? fmtHNum(z.summe) : "",
    })),
    unterschrift: bericht.unterschrift_data,
    unterschriebenAm: bericht.unterschrieben_am
      ? new Date(bericht.unterschrieben_am).toLocaleDateString("de-AT")
      : null,
    // „geprüft am" nur mit echtem Bestätigungsdatum drucken — sonst stünde
    // fälschlich das heutige Datum im PDF, obwohl das Büro noch gar nicht
    // bestätigt hat. Einzige Ausnahme: beim Versand mit frischer Büro-Signatur
    // (Override) passiert die Bestätigung im selben Schritt, dann ist heute
    // korrekt. Ohne Datum bleibt die Zeile im PDF leer.
    bestaetigtAm: bericht.bestaetigt_am
      ? new Date(bericht.bestaetigt_am).toLocaleDateString("de-AT")
      : opts.bueroSignaturOverride
        ? new Date().toLocaleDateString("de-AT")
        : null,
    bestaetigtUnterschrift:
      opts.bueroSignaturOverride ?? bericht.bestaetigt_unterschrift_data ?? null,
  });

  const safeNa = maName.replace(/[^a-zA-Z0-9-]+/g, "_");
  const fileName = `BSB_${safeNa}_${bericht.jahr}-${String(bericht.monat).padStart(2, "0")}_Teil${bericht.teil}.pdf`;

  return { doc, fileName, maName };
}
