// Ordnerpfad für die SharePoint-Ablage fertiger Berichte (bericht-ablegen).
// Reine Funktionen ohne Deno-Abhängigkeit — auch im Playwright-Test geprüft.
//
// J. Maurer, 02.12.2026: „…\Personaleinteilung Zimmerei - General\Stundenlisten 2027 darunter
// Monatlich einen Ordner anlegen“ → ab app_settings.bericht_ablage.<art>.monatsordner_ab
// kommt unter den Jahresordner je Monat „01 Jänner“, „02 Februar“ … (österreichisch, sortiert).

export const MONATE_AT = [
  "Jänner", "Februar", "März", "April", "Mai", "Juni",
  "Juli", "August", "September", "Oktober", "November", "Dezember",
];

export function monatsOrdnerName(monat: number): string {
  if (!Number.isInteger(monat) || monat < 1 || monat > 12) throw new Error(`Ungültiger Monat ${monat}`);
  return `${String(monat).padStart(2, "0")} ${MONATE_AT[monat - 1]}`;
}

export type AblageZiel = { unterordner?: string; monatsordner_ab?: number | null };

/** Ordnerebenen unterhalb der Wurzel, z. B. ["Stundenlisten 2027", "01 Jänner"]. */
export function ablageOrdnerPfad(ziel: AblageZiel, jahr: number, monat: number): string[] {
  const teile: string[] = [];
  const unterName = (ziel.unterordner ?? "{jahr}").replace("{jahr}", String(jahr)).trim();
  if (unterName) teile.push(unterName);
  const ab = Number(ziel.monatsordner_ab);
  if (Number.isFinite(ab) && ab > 0 && jahr >= ab) teile.push(monatsOrdnerName(monat));
  return teile;
}
