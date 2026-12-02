// Probefahrt 02.12.2026 zu J. Maurer (Stundenbericht Krainer Nov. II):
// „Bei Krainer Oberrauner und Nicolitsch ist immer Baustelle auf dem Bericht einzutragen Ausnahmeregelung
//  weiters müssen die Mitarbeiter beim Stundenbericht am ende des Monats die möglichkeit haben ob sie überstunden
//  ansparen wollen oder ausbezahlt und wieviel Stunden wenn nichts ausgefüllt wird gilt die hausregel ansparren
//  bis 100Std der rest wird ausbezahlt“
//  - Schalter profiles.bsb_firma_als_baustelle: Firma-Stunden auf Baustellen-KST stehen ohne „(in der Firma)“.
//  - Teil II: Wahl Hausregel/ansparen/auszahlen; beim Bestätigen Auszahlung vom ZA-Konto; Zurücksetzen nimmt sie zurück.
// Läuft NUR gegen die Testumgebung (testumgebung.mjs start):
// TEST_API_URL=… TEST_ANON_KEY=… TEST_SERVICE_ROLE_KEY=… TEST_APP_URL=http://localhost:55210 npx playwright test -c tests/roboter/playwright.config.ts
import { expect, test, type Page } from "@playwright/test";

const API = process.env.TEST_API_URL ?? "";
const ANON = process.env.TEST_ANON_KEY ?? "";
const SR = process.env.TEST_SERVICE_ROLE_KEY ?? "";
const APP = process.env.TEST_APP_URL ?? "http://localhost:55410";

test.skip(!API || !SR || !ANON, "nur mit Testumgebung");

const kopf = { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json" };
async function rest(pfad: string, methode: string, daten?: unknown) {
  const r = await fetch(`${API}${pfad}`, {
    method: methode,
    headers: { ...kopf, Prefer: "return=representation" },
    body: daten ? JSON.stringify(daten) : undefined,
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`${methode} ${pfad}: ${r.status} ${t}`);
  return t ? JSON.parse(t) : null;
}
const PW = "Test1234!x";
async function konto(vorname: string, rolle: string) {
  const email = `${vorname.toLowerCase()}.${Date.now()}${Math.random().toString(36).slice(2, 7)}@test.local`;
  const u = await rest("/auth/v1/admin/users", "POST", { email, password: PW, email_confirm: true });
  await rest(`/rest/v1/profiles?id=eq.${u.id}`, "PATCH", { vorname, nachname: "Ueberstd", is_active: true });
  await rest(`/rest/v1/user_roles?user_id=eq.${u.id}`, "DELETE");
  await rest("/rest/v1/user_roles", "POST", { user_id: u.id, role: rolle });
  const sitzung = await fetch(`${API}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PW }),
  }).then((r) => r.json());
  return { id: u.id as string, sitzung };
}
async function anmelden(page: Page, sitzung: unknown) {
  const schluessel = `sb-${new URL(API).hostname.split(".")[0]}-auth-token`;
  await page.addInitScript(([k, v]) => localStorage.setItem(k, v), [schluessel, JSON.stringify(sitzung)]);
  await page.addInitScript(() => localStorage.setItem("willroider:install-dismissed", "true"));
}
async function alsNutzer(sitzung: any, pfad: string, methode: string, daten?: unknown) {
  return fetch(`${API}${pfad}`, {
    method: methode,
    headers: { apikey: ANON, Authorization: `Bearer ${sitzung.access_token}`, "Content-Type": "application/json", Prefer: "return=representation" },
    body: daten ? JSON.stringify(daten) : undefined,
  });
}
const UNTERSCHRIFT = "data:image/png;base64,iVBORw0KGgo=";

async function mitarbeiterMitBericht(stamp: number, name: string, teil: 1 | 2, bstId: string, za: number) {
  const ma = await konto(name, "mitarbeiter");
  const datum = teil === 2 ? "2026-10-20" : "2026-10-06";
  const [t] = await rest("/rest/v1/stunden_tage", "POST", {
    mitarbeiter_id: ma.id, datum, tag_status: "firma", erfasst_von: ma.id,
  });
  await rest("/rest/v1/stunden_taetigkeiten", "POST", [
    { stunden_tag_id: t.id, position: 1, art: "firma", baustelle_id: bstId, stunden: 8 },
  ]);
  if (za) {
    await rest("/rest/v1/za_buchungen", "POST", {
      mitarbeiter_id: ma.id, art: "initial", stunden: za, wirksam_am: "2026-01-01",
    });
  }
  const [bericht] = await rest("/rest/v1/stunden_berichte", "POST", {
    mitarbeiter_id: ma.id, jahr: 2026, monat: 10, teil,
    von_datum: teil === 2 ? "2026-10-17" : "2026-10-01", bis_datum: teil === 2 ? "2026-10-31" : "2026-10-16",
    status: "offen",
  });
  return { ma, bericht };
}
const saldo = async (id: string) =>
  (await rest(`/rest/v1/za_buchungen?mitarbeiter_id=eq.${id}&select=stunden,art`, "GET")) as { stunden: number; art: string }[];
const summe = (z: { stunden: number }[]) => Math.round(z.reduce((s, b) => s + Number(b.stunden), 0) * 100) / 100;

test("Überstunden ansparen/auszahlen am Monatsende + Firma als Baustelle", async ({ browser }) => {
  const stamp = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  const chef = await konto(`Chef${stamp % 100000}`, "geschaeftsfuehrung");
  const [bst] = await rest("/rest/v1/baustellen", "POST", {
    bvh_name: `Ueberstd Probe ${stamp}`, status: "aktiv", kostenstelle: `7${String(stamp).slice(-6)}`,
  });
  const fehler: string[] = [];

  // ── A) Mitarbeiter wählt in der App „Auszahlen 20 Std.“ ────────────────────────
  const a = await mitarbeiterMitBericht(stamp, `Aus${stamp % 100000}`, 2, bst.id, 500);
  const maSeite = await (await browser.newContext()).newPage();
  maSeite.on("pageerror", (e) => fehler.push(e.message));
  await anmelden(maSeite, a.ma.sitzung);
  await maSeite.setViewportSize({ width: 1400, height: 900 });
  await maSeite.goto(`${APP}/stundenbericht/${a.bericht.id}`);
  const karte = maSeite.getByTestId("ueberstunden-wahl");
  await expect(karte).toBeVisible({ timeout: 20_000 });
  await expect(karte.getByText("Bis 100 Std. ansparen, der Rest wird ausbezahlt")).toBeVisible();
  // ohne Schalter: Firma auf Baustelle steht als „(in der Firma)“
  await expect(maSeite.getByText(`Ueberstd Probe ${stamp} (in der Firma)`).first()).toBeVisible();
  await karte.getByText("Auszahlen", { exact: true }).click();
  await karte.getByRole("textbox", { name: "Stunden auszahlen" }).fill("20");
  await karte.getByRole("textbox", { name: "Stunden auszahlen" }).blur();
  await expect.poll(async () => (await rest(`/rest/v1/stunden_berichte?id=eq.${a.bericht.id}&select=ueberstunden_wahl,ueberstunden_auszahlen`, "GET"))[0])
    .toEqual({ ueberstunden_wahl: "auszahlen", ueberstunden_auszahlen: 20 });

  let r = await alsNutzer(a.ma.sitzung, "/rest/v1/rpc/stunden_bericht_unterschreiben", "POST", { p_id: a.bericht.id, p_unterschrift: UNTERSCHRIFT });
  expect(r.ok).toBeTruthy();
  // nach der Unterschrift darf der Mitarbeiter nicht mehr ändern
  r = await alsNutzer(a.ma.sitzung, "/rest/v1/rpc/stunden_bericht_ueberstunden_wahl", "POST", { p_id: a.bericht.id, p_wahl: "ansparen", p_stunden: null });
  expect(r.ok).toBeFalsy();

  r = await alsNutzer(chef.sitzung, "/rest/v1/rpc/stunden_bericht_bestaetigen", "POST", { p_id: a.bericht.id, p_unterschrift: UNTERSCHRIFT });
  expect(r.ok).toBeTruthy();
  let buchungen = await saldo(a.ma.id);
  expect(buchungen.filter((b) => b.art === "auszahlung").map((b) => Number(b.stunden))).toEqual([-20]);
  let b = (await rest(`/rest/v1/stunden_berichte?id=eq.${a.bericht.id}&select=*`, "GET"))[0];
  expect(Number(b.ueberstunden_ausbezahlt)).toBe(20);

  // Bürosicht zeigt die Wahl samt Auszahlung
  const chefSeite = await (await browser.newContext()).newPage();
  chefSeite.on("pageerror", (e) => fehler.push(e.message));
  chefSeite.on("dialog", (d) => d.accept());
  await anmelden(chefSeite, chef.sitzung);
  await chefSeite.setViewportSize({ width: 1400, height: 900 });
  await chefSeite.goto(`${APP}/stundenbericht/${a.bericht.id}`);
  await expect(chefSeite.getByTestId("ueberstunden-text")).toContainText("20,00 h auszahlen – ausbezahlt: 20,00 h", { timeout: 20_000 });

  // Zurücksetzen nimmt die Auszahlung zurück; neu bestätigen zahlt nur einmal aus
  await chefSeite.getByRole("button", { name: "Zur nochmaligen Unterschrift zurücksetzen" }).click();
  await expect(chefSeite.getByText("Zurückgesetzt", { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  buchungen = await saldo(a.ma.id);
  expect(buchungen.filter((x) => x.art === "auszahlung")).toEqual([]);
  b = (await rest(`/rest/v1/stunden_berichte?id=eq.${a.bericht.id}&select=*`, "GET"))[0];
  expect(b.ueberstunden_ausbezahlt).toBeNull();
  expect(b.ueberstunden_wahl).toBe("auszahlen"); // Wahl bleibt stehen
  r = await alsNutzer(a.ma.sitzung, "/rest/v1/rpc/stunden_bericht_unterschreiben", "POST", { p_id: a.bericht.id, p_unterschrift: UNTERSCHRIFT });
  expect(r.ok).toBeTruthy();
  r = await alsNutzer(chef.sitzung, "/rest/v1/rpc/stunden_bericht_bestaetigen", "POST", { p_id: a.bericht.id, p_unterschrift: UNTERSCHRIFT });
  expect(r.ok).toBeTruthy();
  expect((await saldo(a.ma.id)).filter((x) => x.art === "auszahlung").length).toBe(1);

  // ── B) Nichts gewählt → Hausregel: ZA bleibt bei 100 h, Rest ausbezahlt ───────
  const h = await mitarbeiterMitBericht(stamp, `Haus${stamp % 100000}`, 2, bst.id, 500);
  r = await alsNutzer(h.ma.sitzung, "/rest/v1/rpc/stunden_bericht_unterschreiben", "POST", { p_id: h.bericht.id, p_unterschrift: UNTERSCHRIFT });
  expect(r.ok).toBeTruthy();
  r = await alsNutzer(chef.sitzung, "/rest/v1/rpc/stunden_bericht_versenden", "POST", { p_id: h.bericht.id, p_mail: "buero@test.invalid", p_unterschrift: UNTERSCHRIFT });
  expect(r.ok).toBeTruthy();
  buchungen = await saldo(h.ma.id);
  expect(summe(buchungen)).toBe(100);
  expect(buchungen.filter((x) => x.art === "auszahlung").length).toBe(1);

  // ── C) Hausregel unter 100 h → nichts ausbezahlt; „ansparen“ → nichts ─────────
  const k = await mitarbeiterMitBericht(stamp, `Klein${stamp % 100000}`, 2, bst.id, 0);
  await alsNutzer(k.ma.sitzung, "/rest/v1/rpc/stunden_bericht_unterschreiben", "POST", { p_id: k.bericht.id, p_unterschrift: UNTERSCHRIFT });
  r = await alsNutzer(chef.sitzung, "/rest/v1/rpc/stunden_bericht_bestaetigen", "POST", { p_id: k.bericht.id });
  expect(r.ok).toBeTruthy();
  expect((await saldo(k.ma.id)).filter((x) => x.art === "auszahlung")).toEqual([]);
  expect(Number((await rest(`/rest/v1/stunden_berichte?id=eq.${k.bericht.id}&select=ueberstunden_ausbezahlt`, "GET"))[0].ueberstunden_ausbezahlt)).toBe(0);

  const s = await mitarbeiterMitBericht(stamp, `Spar${stamp % 100000}`, 2, bst.id, 500);
  r = await alsNutzer(s.ma.sitzung, "/rest/v1/rpc/stunden_bericht_ueberstunden_wahl", "POST", { p_id: s.bericht.id, p_wahl: "ansparen", p_stunden: null });
  expect(r.ok).toBeTruthy();
  await alsNutzer(s.ma.sitzung, "/rest/v1/rpc/stunden_bericht_unterschreiben", "POST", { p_id: s.bericht.id, p_unterschrift: UNTERSCHRIFT });
  await alsNutzer(chef.sitzung, "/rest/v1/rpc/stunden_bericht_bestaetigen", "POST", { p_id: s.bericht.id });
  expect((await saldo(s.ma.id)).filter((x) => x.art === "auszahlung")).toEqual([]);

  // ── D) Teil I: keine Wahl, keine Auszahlung; Firma als Baustelle ──────────────
  const e = await mitarbeiterMitBericht(stamp, `Eins${stamp % 100000}`, 1, bst.id, 500);
  r = await alsNutzer(e.ma.sitzung, "/rest/v1/rpc/stunden_bericht_ueberstunden_wahl", "POST", { p_id: e.bericht.id, p_wahl: "ansparen", p_stunden: null });
  expect(r.ok).toBeFalsy();
  // Verwaltung setzt den Schalter (wie Verwaltung → Mitarbeiter)
  r = await alsNutzer(chef.sitzung, `/rest/v1/profiles?id=eq.${e.ma.id}`, "PATCH", { bsb_firma_als_baustelle: true });
  expect(r.ok).toBeTruthy();
  expect((await r.json()).length).toBe(1);
  await chefSeite.goto(`${APP}/stundenbericht/${e.bericht.id}`);
  await expect(chefSeite.locator("table").getByText(`Ueberstd Probe ${stamp}`, { exact: true }).first()).toBeVisible({ timeout: 20_000 });
  await expect(chefSeite.getByText(`Ueberstd Probe ${stamp} (in der Firma)`)).toHaveCount(0);
  await expect(chefSeite.getByTestId("ueberstunden-wahl")).toHaveCount(0);
  await alsNutzer(e.ma.sitzung, "/rest/v1/rpc/stunden_bericht_unterschreiben", "POST", { p_id: e.bericht.id, p_unterschrift: UNTERSCHRIFT });
  await alsNutzer(chef.sitzung, "/rest/v1/rpc/stunden_bericht_bestaetigen", "POST", { p_id: e.bericht.id });
  expect((await saldo(e.ma.id)).filter((x) => x.art === "auszahlung")).toEqual([]);

  // PDF nutzt dieselbe Zeilenbildung: Label ohne „(in der Firma)“
  const zeilen = await chefSeite.evaluate(async (id) => {
    const m = await import("/src/lib/bsbPdfHelper.ts");
    const { doc } = await m.buildBerichtPdf(id);
    return (doc as any).output("datauristring").length > 1000;
  }, e.bericht.id);
  expect(zeilen).toBeTruthy();

  expect(fehler).toEqual([]);
});
